/** Shared between the API routes (immediate launch) and the worker (scheduled launch), so both queue messages the same way. */

/** Contacts eligible for a campaign right now: opted in, not opted out, not blocked (WhatsApp), not messaged on this channel in the cool-off window. */
export function eligibleIds(db, { userId, channel, groupId = null, weeklyPerContact, now }) {
  const col = channel === 'whatsapp' ? 'phone' : 'email'; // allowlisted, never user input
  const cutoff = now - weeklyPerContact * 7 * 86400000;
  const block = channel === 'whatsapp' ? 'AND wa_blocked = 0' : '';
  // channel = ? is belt-and-braces alongside the column check above: WhatsApp and email are two
  // separate address books now, so a row's channel and its populated column always agree, but this
  // keeps a broadcast from ever reaching the wrong book even if that ever stopped being true.
  // source <> 'sample' is a hard rule, not a preference: sample/demo contacts are fake people for
  // trying the product out, and must never receive a real send regardless of opted_in or any setting.
  return db.prepare(`SELECT id FROM contacts WHERE user_id = ? AND channel = ? AND opted_in = 1 AND opted_out_at IS NULL AND (source IS NULL OR source <> 'sample') AND ${col} IS NOT NULL ${block} ${groupId ? 'AND group_id = ?' : ''}
    AND id NOT IN (SELECT m.contact_id FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE m.user_id = ? AND m.channel = ? AND c.kind = 'broadcast' AND m.status IN ('sent','queued') AND COALESCE(m.sent_at, m.created_at) > ?)`)
    .all(...[userId, channel, ...(groupId ? [groupId] : []), userId, channel, cutoff]).map((r) => r.id);
}

/** Insert one queued message per contact. When the campaign has alternate wordings, each message gets one picked at random, so a bulk send doesn't read as identical copy-paste text. */
export function queueMessages(db, campaign, userId, ids, now, rng = Math.random) {
  let variants = [];
  try { variants = JSON.parse(campaign.variants || '[]'); } catch { /* ignore */ }
  const ins = db.prepare('INSERT INTO messages (campaign_id, contact_id, user_id, channel, body, created_at) VALUES (?,?,?,?,?,?)');
  for (const id of ids) {
    const body = variants.length ? [campaign.body, ...variants][Math.floor(rng() * (variants.length + 1))] : null;
    ins.run(campaign.id, id, userId, campaign.channel, body, now);
  }
}
