// Designed starter templates. Pure data, shared by the server (seeding) and the preview.
import { defaultBlock as B } from './email-blocks.js';

const hi = 'Hello {{first_name | default: "there"}},';
const foot = (extra = {}) => ({ ...B('footer'), text: 'Your business name\nYour address', ...extra });
const p = (text, extra = {}) => ({ ...B('paragraph'), text, ...extra });
const btn = (label, color, extra = {}) => ({ ...B('button'), label, url: 'https://yourbusiness.com', color, ...extra });
const h = (text, extra = {}) => ({ ...B('heading'), text, ...extra });
const sp = (height = 16) => ({ ...B('spacer'), height });

export const TEMPLATE_DESIGNS = [
  { category: 'Welcome', subject: 'Welcome, {{first_name | default: "friend"}}', preview: 'Here is how to get started', theme: { bg: '#ede9fe' }, blocks: [
    { ...B('hero'), eyebrow: 'Welcome', title: 'We are glad\nyou are here', text: 'Your account is ready. Here is how to get the most out of it.', label: 'Get started', bg: '#6d28d9', btnBg: '#ffffff', btnColor: '#6d28d9' },
    sp(16), p(hi + '\n\nThank you for joining us. It takes about five minutes to get set up.'),
    { ...B('steps'), color: '#6d28d9', items: [{ title: 'Complete your profile', text: 'Tell us a little about you so we can personalise things.' }, { title: 'Explore what we offer', text: 'Browse the essentials and pick what suits you.' }, { title: 'Reach out any time', text: 'Reply to this email and a real person will answer.' }] },
    sp(8), foot()] },

  { category: 'Newsletter', subject: 'Your monthly update', preview: 'Three things worth your time this month', theme: { bg: '#e8ecf4', font: 'serif' }, blocks: [
    { ...B('brandbar'), text: 'THE MONTHLY', bg: '#14213d', color: '#ffffff', align: 'center' },
    sp(8), h('This month at a glance', { size: 30, align: 'center', color: '#14213d' }), p('Issue 01', { align: 'center', color: '#8a8aa0' }), { ...B('divider'), color: '#14213d' },
    p(hi + '\n\nHere are the three things we want you to know this month.'),
    { ...B('columns'), left: '**News**\nAdd your first story. Keep it to a few lines and link to the full article.', right: '**Tips**\nShare one useful tip your readers can use today.' },
    sp(8), { ...B('divider') }, btn('Read the full issue', '#14213d'), sp(8),
    foot({ bg: '#14213d', color: '#cbd2e6' })] },

  { category: 'Promotional', subject: '{Save|Get} 20% this week', preview: 'A thank-you offer, until Friday', theme: { bg: '#ffe4e6' }, blocks: [
    { ...B('hero'), eyebrow: 'This week only', title: '20% off\neverything', text: 'A thank-you from us. Ends Friday at midnight.', label: 'Shop the sale', bg: '#e11d48', btnBg: '#ffffff', btnColor: '#e11d48' },
    sp(8), p(hi + '\n\nYou have been with us from the start, so here is something back.', { align: 'center' }),
    { ...B('highlight'), big: 'THANKS20', caption: 'Enter this code at checkout', bg: '#fff1f2', color: '#e11d48', border: '#fda4af' },
    btn('Use my code', '#1c1b29'), sp(8), p('Terms: add your conditions and expiry here.', { align: 'center', color: '#8a8aa0' }), foot()] },

  { category: 'Product announcement', subject: 'Introducing our newest product', preview: 'Something new is here', theme: { bg: '#dbeafe' }, blocks: [
    { ...B('brandbar'), text: 'Your business', bg: '#ffffff', color: '#2563eb' },
    { ...B('hero'), eyebrow: 'Just launched', title: 'Meet the new\nthing you asked for', text: 'We built this to solve a problem you told us about.', label: 'See what is new', bg: '#2563eb', btnBg: '#ffffff', btnColor: '#2563eb' },
    sp(16), p(hi + '\n\nHere is what it does, in three short points.'),
    { ...B('steps'), color: '#2563eb', items: [{ title: 'Faster', text: 'Do in minutes what used to take an afternoon.' }, { title: 'Simpler', text: 'No setup, nothing to install.' }, { title: 'Built for you', text: 'Made from the feedback you sent us.' }] },
    sp(8), btn('Try it today', '#2563eb'), sp(8), foot()] },

  { category: 'Event invitation', subject: 'You are invited', preview: 'Save your seat', theme: { bg: '#1c2541' }, blocks: [
    { ...B('hero'), eyebrow: 'You are invited', title: 'An evening of\nideas and good company', text: 'We would love to see you there.', label: 'Reserve my seat', bg: '#14213d', color: '#ffffff', btnBg: '#fca311', btnColor: '#14213d' },
    sp(16), p(hi + '\n\nJoin us for a relaxed evening of talks and conversation.'),
    { ...B('details'), rows: [{ k: 'Date', v: 'Saturday, 12 December' }, { k: 'Time', v: '4:00 pm' }, { k: 'Place', v: 'Add venue, Lagos' }, { k: 'Dress', v: 'Smart casual' }] },
    sp(8), btn('Reserve my seat', '#14213d'), sp(8), p('Seats are limited, so please reply early.', { align: 'center', color: '#8a8aa0' }), foot()] },

  { category: 'Transactional notification', subject: 'Your request was received', preview: 'Reference {{first_name | default: "your"}} details inside', theme: { bg: '#f1f5f9' }, blocks: [
    { ...B('brandbar'), text: 'Your business', bg: '#0f766e', color: '#ffffff' },
    sp(8), h('We have your request', { size: 26, color: '#0f172a' }), p(hi + '\n\nWe received your request and will respond within one working day.'),
    { ...B('details'), rows: [{ k: 'Reference', v: 'REQ-000123' }, { k: 'Received', v: 'Today' }, { k: 'Status', v: 'In review' }] },
    sp(8), btn('View details', '#0f766e', { align: 'left' }), sp(8), p('If you did not make this request, reply to this email.', { color: '#8a8aa0' }), foot()] },

  { category: 'Birthday', subject: 'Happy birthday, {{first_name | default: "friend"}}', preview: 'A small gift from us', theme: { bg: '#fce7f3' }, blocks: [
    { ...B('hero'), eyebrow: 'Today is your day', title: 'Happy birthday,\n{{first_name | default: "friend"}}', text: 'Wishing you a wonderful day full of good things.', label: '', bg: '#db2777', btnBg: '#ffffff', btnColor: '#db2777' },
    sp(16), p(hi + '\n\nWe are lucky to have you with us. Here is a small gift to make your day even better.', { align: 'center' }),
    { ...B('highlight'), big: 'BDAY15', caption: '15% off, valid for 7 days', bg: '#fdf2f8', color: '#db2777', border: '#f9a8d4' },
    btn('Claim my gift', '#db2777'), sp(8), foot()] },

  { category: 'Anniversary', subject: 'Celebrating with you', preview: 'Thank you for another year together', theme: { bg: '#f5efe3', font: 'serif' }, blocks: [
    { ...B('hero'), eyebrow: 'Another year together', title: 'Thank you', text: 'It has been a privilege to work with you.', label: '', bg: '#3b2f1e', color: '#f5e6c4', btnBg: '#c9a14a', btnColor: '#3b2f1e' },
    sp(16), p(hi + '\n\nThis month marks another year since we started together. We are grateful for your trust, and we look forward to what comes next.'),
    { ...B('divider'), color: '#c9a14a' }, p('With thanks,\nThe team', { color: '#6b5a3c' }), btn('See what is new', '#3b2f1e'), sp(8), foot()] },

  { category: 'Follow-up', subject: 'Following up', preview: 'A quick note', theme: { bg: '#f4f4f8' }, blocks: [
    sp(8), p(hi + '\n\nI wanted to check whether you had a chance to look at my earlier message.\n\nIf now is not the right time, no problem at all. If you have questions, reply here and I will answer personally.\n\nWould a short call this week suit you?'),
    btn('Book a call', '#6d28d9', { align: 'left' }), sp(8), p('Warm regards,\nYour name\nYour business', { color: '#6b6b7a' }), foot()] },

  { category: 'Re-engagement', subject: 'We miss you', preview: 'Still want to hear from us?', theme: { bg: '#ccfbf1' }, blocks: [
    { ...B('hero'), eyebrow: 'It has been a while', title: 'We miss you', text: 'A lot has changed since your last visit.', label: 'Come back', bg: '#0d9488', btnBg: '#ffffff', btnColor: '#0d9488' },
    sp(16), p(hi + '\n\nWe have not heard from you for some time, and we would love to have you back. Here is a little welcome back.', { align: 'center' }),
    { ...B('highlight'), big: 'WELCOME BACK', caption: 'Ask for this at your next visit', bg: '#f0fdfa', color: '#0d9488', border: '#5eead4' },
    sp(8), p('If you would rather not hear from us, there is nothing to do. You can unsubscribe below at any time.', { align: 'center', color: '#8a8aa0' }), foot()] },
];
