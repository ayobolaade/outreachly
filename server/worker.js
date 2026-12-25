import { dailyCap, between } from './limits.js';
import { firstName, localDate, localHour } from './util.js';
import { eligibleIds, queueMessages } from './campaigns.js';

/** Scheduled campaigns whose time has come: queue their messages and start sending, same as an immediate launch. */
export function promoteScheduled(db, { now = Date.now(), settingsFor }) {
  const due = db.prepare("SELECT * FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= ?").all(now);
  for (const c of due) {
    const ids = eligibleIds(db, { userId: c.user_id, channel: c.channel, groupId: c.group_id, weeklyPerContact: settingsFor(c.user_id).weeklyPerContact, now });
    if (!ids.length) {
      db.prepare("UPDATE campaigns SET status='draft', scheduled_at=NULL, pause_reason='No eligible contacts when the schedule fired. Review and launch again.' WHERE id=?").run(c.id);
      continue;
    }
    db.exec('BEGIN');
    try {
      queueMessages(db, c, c.user_id, ids, now);
      db.prepare("UPDATE campaigns SET status='running', launched_at=?, scheduled_at=NULL, pause_reason=NULL WHERE id=?").run(now, c.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}

/**
 * One scheduler pass. Sends at most one message per running campaign, and only when every
 * safety rule allows it: pause timers, sending hours, daily cap, gap, batch pause, failure rate.
 * Clock and randomness are injected so the behaviour is testable.
 */
export async function tick(db, { now = Date.now(), rng = Math.random, providers, settingsFor, baseUrl = '' }) {
  promoteScheduled(db, { now, settingsFor });
  const campaigns = db.prepare("SELECT * FROM campaigns WHERE status = 'running' AND channel = 'whatsapp'").all();
  let sent = 0;
  for (const c of campaigns) {
    const s = settingsFor(c.user_id);
    if (c.pause_until && now < c.pause_until) continue;
    if (c.next_send_at && now < c.next_send_at) continue;
    const hour = localHour(now, s.tz);
    if (hour < s.hours[0] || hour >= s.hours[1]) continue;

    const st = db.prepare("SELECT SUM(status='sent') ok, SUM(status='failed') bad FROM messages WHERE campaign_id = ?").get(c.id);
    const ok = Number(st.ok ?? 0), bad = Number(st.bad ?? 0);
    if (ok + bad >= s.minSample && (bad / (ok + bad)) * 100 > s.failurePct) {
      db.prepare("UPDATE campaigns SET status='paused', pause_reason=? WHERE id=?")
        .run(`Paused automatically: ${bad} of ${ok + bad} messages failed.`, c.id);
      continue;
    }

    const today = localDate(now, s.tz);
    const sentToday = db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id=? AND channel=? AND status='sent' AND sent_day=?")
      .get(c.user_id, c.channel, today).n;
    const first = db.prepare("SELECT MIN(sent_at) m FROM messages WHERE user_id=? AND channel=? AND status='sent'").get(c.user_id, c.channel);
    const ageDays = first.m ? Math.floor((now - first.m) / 86400000) : 0;
    if (sentToday >= dailyCap(s, ageDays)) continue;

    const msg = db.prepare(`SELECT m.id, m.body, ct.name, ct.phone, ct.email, ct.opted_in, ct.opted_out_at, ct.unsub_token
      FROM messages m JOIN contacts ct ON ct.id = m.contact_id
      WHERE m.campaign_id = ? AND m.status = 'queued' ORDER BY m.id LIMIT 1`).get(c.id);
    if (!msg) { db.prepare("UPDATE campaigns SET status='completed' WHERE id=?").run(c.id); continue; }
    if (!msg.opted_in || msg.opted_out_at) {
      db.prepare("UPDATE messages SET status='skipped', error='Contact opted out' WHERE id=?").run(msg.id);
      continue;
    }

    const name = firstName(msg.name);
    let body = (msg.body ?? c.body).replaceAll('{{name}}', name);
    if (c.channel === 'email') body += `\n\nTo stop receiving these emails: ${baseUrl}/u/${msg.unsub_token}`;
    const provider = providers[c.channel];
    const to = c.channel === 'whatsapp' ? msg.phone : msg.email;
    let pollOptions = []; try { pollOptions = JSON.parse(c.poll_options || '[]'); } catch { /* ignore */ }
    const r = await provider.send({
      to, body, subject: c.subject, template: c.template, useName: !!c.use_name, name,
      mediaUrl: c.media_url ?? null, mediaType: c.media_type ?? null, mediaCaption: c.media_caption ?? null, pollOptions,
    });

    if (r.ok) {
      db.prepare("UPDATE messages SET status='sent', provider_id=?, sent_at=?, sent_day=? WHERE id=?").run(r.id ?? null, now, today, msg.id);
      sent++;
    } else {
      db.prepare("UPDATE messages SET status='failed', error=?, sent_at=?, sent_day=? WHERE id=?").run(r.error ?? 'Send failed', now, today, msg.id);
    }

    const batch = c.batch_count + 1;
    const nextSend = now + Math.round(between(rng, s.gapSec[0], s.gapSec[1]) * 1000);
    if (batch >= s.batchSize) {
      const pauseUntil = now + Math.round(between(rng, s.batchPauseMin[0], s.batchPauseMin[1]) * 60000);
      db.prepare('UPDATE campaigns SET batch_count=0, next_send_at=?, pause_until=? WHERE id=?').run(nextSend, pauseUntil, c.id);
    } else {
      db.prepare('UPDATE campaigns SET batch_count=?, next_send_at=? WHERE id=?').run(batch, nextSend, c.id);
    }
  }
  return sent;
}
