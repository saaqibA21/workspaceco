const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../public/smart.js');

// Saturday 26 December 2026, 10:00
const now = new Date(2026, 11, 26, 10, 0);
const users = [{ id: 'u1', name: 'Priya Shah' }, { id: 'u2', name: 'Sam' }];
const read = (text, extra) => parse(text, { now, users, ...extra });
const check = (text, expected, extra) => {
  const got = read(text, extra);
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(got[key], value, `${text} -> ${key}`);
};

test('Smart capture reads events with dates and times', () => {
  check('Call Sam tomorrow at 3pm', { type: 'event', title: 'Call Sam', date: '2026-12-27', time: '15:00' });
  check('Team lunch friday 12:30', { type: 'event', title: 'Team lunch', date: '2027-01-01', time: '12:30' });
  check('Dentist on 5 Jan at 9.15am', { type: 'event', title: 'Dentist', date: '2027-01-05', time: '09:15' });
  check('Demo at 4', { type: 'event', title: 'Demo', date: '2026-12-26', time: '16:00' });
  check('Standup 9am', { type: 'event', date: '2026-12-27', time: '09:00' }); // 9am has passed today
  check('remind me to water the plants at noon', { type: 'event', title: 'Water the plants', date: '2026-12-26', time: '12:00' });
});

test('Smart capture reads to-dos with due dates, people and priority', () => {
  check('Buy paint by friday', { type: 'todo', title: 'Buy paint', date: '2027-01-01', time: '' });
  check('Send invoice @priya urgent', { type: 'todo', title: 'Send invoice', assigneeId: 'u1', priority: 'high' });
  check('Fix the login page !low', { type: 'todo', title: 'Fix the login page', priority: 'low', date: '' });
  check('Pay rent 5000 on 1 january', { type: 'todo', title: 'Pay rent 5000', date: '2027-01-01' });
  check('Report due in 2 weeks', { type: 'todo', title: 'Report', date: '2027-01-09' });
  check('Email @nobody', { type: 'todo', title: 'Email @nobody', assigneeId: '' });
  check('todo: logo ideas', { type: 'todo', title: 'Logo ideas' });
});

test('Smart capture reads money that has already moved', () => {
  check('Paid 500 for ads', { type: 'money', title: 'Ads', amount: 500, flow: 'expense' });
  check('spent ₹1,250.50 on lunch yesterday', { type: 'money', title: 'Lunch', date: '2026-12-25', amount: 1250.5, flow: 'expense' });
  check('Received 20k from Acme', { type: 'money', title: 'Acme', amount: 20000, flow: 'income' });
  check('Bought chairs for 3200', { type: 'money', title: 'Bought chairs', amount: 3200 });
});

test('Smart capture leaves ordinary thoughts alone', () => {
  for (const text of ['The logo feels too heavy', 'He sat in the sun', 'We may need 3 colours', 'Chapter 12 is the best one', 'March was slow']) {
    check(text, { type: 'note', title: text, date: '', time: '' });
  }
  check('Ideas for launch\nposter\nvideo tomorrow 3pm', { type: 'note', title: 'Ideas for launch', points: ['poster', 'video tomorrow 3pm'] });
  check('', { type: 'note', title: '' });
  check('31/02 party', { date: '' });
});

test('Smart capture follows the local date order', () => {
  check('Buy cake 5/1', { date: '2027-01-05' });
  check('Buy cake 5/1', { date: '2027-05-01' }, { dayFirst: false });
  check('Buy cake next monday', { date: '2026-12-28' });
  check('Buy cake next sunday', { date: '2027-01-03' });
});

test('Smart capture reads repeats, stretches of time and people', () => {
  check('Weekly team standup every monday 10am', { type: 'event', title: 'Weekly team standup', date: '2026-12-28', time: '10:00', repeat: 'weekly' });
  check('Pay salaries on 1st of every month', { type: 'todo', title: 'Pay salaries', date: '2027-01-01', repeat: 'monthly' });
  check('Standup every weekday 9:30am', { type: 'event', date: '2026-12-28', time: '09:30', repeat: 'weekdays' });
  check('Meet Sam 3-4pm tomorrow', { type: 'event', title: 'Meet Sam', time: '15:00', endTime: '16:00' });
  check('2 hour workshop tomorrow 2pm to 4pm', { type: 'event', title: '2 hour workshop', time: '14:00', endTime: '16:00' });
  check('lunch 11-1pm friday', { type: 'event', time: '11:00', endTime: '13:00' });
  check('Party 9pm to 1am friday', { type: 'event', title: 'Party', time: '21:00', endTime: '' });
  check('Need 3-4 people', { type: 'note' });
  check('Book flights 3 to 5 January', { type: 'todo', title: 'Book flights 3 to 5 January', date: '' });
  check('Priya to finish the pricing page by monday', { type: 'todo', title: 'Finish the pricing page', assigneeId: 'u1', date: '2026-12-28' });
  check('Hire a designer', { type: 'todo', title: 'Hire a designer' });
  check('Got 2 new signups today', { type: 'note', title: 'Got 2 new signups today' });
  check('AWS bill 8000', { type: 'money', title: 'AWS bill', amount: 8000, flow: 'expense' });
  check('Rent 25000 due on 5 January', { type: 'todo', title: 'Rent 25000', date: '2027-01-05' });
});

test('Smart capture moves an event that is already there', () => {
  const events = [{ id: 'e1', title: 'Investor call', date: '2026-12-29', time: '16:00', endTime: '16:30' }];
  check('Move investor call to Wednesday 5pm', { type: 'event', moveId: 'e1', moveFrom: '2026-12-29', date: '2026-12-30', time: '17:00', endTime: '17:30' }, { events });
  check('Move the desk to the other room', { type: 'todo', moveId: '' }, { events });
  check('Move board meeting to friday', { type: 'todo', moveId: '' }, { events });
});
