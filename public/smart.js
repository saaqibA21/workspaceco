// Smart capture: turns one line of plain English into a note, to-do, event or ledger entry.
// Pure and local (nothing leaves the browser). Shared with the tests through module.exports.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CGSmart = factory();
})(typeof self === 'undefined' ? this : self, () => {
  const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const LEAD = '(?:\\b(?:on|by|due|before|this|for|until)\\s+)*';
  const CURRENCY = '(?:₹|\\$|€|£|\\brs\\.?|\\binr\\b|\\busd\\b|\\beur\\b|\\bgbp\\b)';
  const NUMBER = '(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s?(k\\b|lakh\\b)?';
  const ACTIONS = new Set('add answer apply approve arrange ask assign book build buy call cancel change check clean collect complete confirm contact copy create cut deliver design discuss do download draft edit email file finalise finalize find finish fix follow get give go hire install interview invite launch make mail measure message move negotiate onboard order organise organize pack paint pay phone pick pitch plan post prepare print publish read recruit register remind remove renew repair replace reply research return review schedule send set share ship sign sort submit talk tell test text tidy translate try update upload visit wash water write'.split(' '));

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  const fromIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const clockOf = (n) => (n < 24 * 60 ? `${pad(Math.floor(n / 60))}:${pad(n % 60)}` : '');

  // ------------------------------------------------------------------ things that repeat
  const REPEATS = { daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month' };
  const STEP = { daily: 1, weekdays: 1, weekly: 7, biweekly: 14 };
  const inMonth = (year, month, day) => new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));

  /** Dates (yyyy-mm-dd) an event falls on between two dates. An event that doesn't repeat has one. */
  function occurrences(event, from, to) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(event.date || '')) return [];
    if (!REPEATS[event.repeat]) return event.date >= from && event.date <= to ? [event.date] : [];
    const last = event.repeatUntil && event.repeatUntil < to ? event.repeatUntil : to;
    const start = fromIso(event.date);
    const first = fromIso(from > event.date ? from : event.date);
    const monthly = event.repeat === 'monthly';
    const gap = monthly
      ? (first.getFullYear() - start.getFullYear()) * 12 + first.getMonth() - start.getMonth()
      : Math.floor(Math.round((first - start) / 86400000) / STEP[event.repeat]);
    const out = [];
    for (let n = Math.max(0, gap); out.length < 800; n += 1) {
      const d = monthly ? inMonth(start.getFullYear(), start.getMonth() + n, start.getDate()) : addDays(start, n * STEP[event.repeat]);
      const day = iso(d);
      if (day > last) break;
      if (event.repeat === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) continue;
      if (day >= from && !(event.skip || []).includes(day)) out.push(day);
    }
    return out;
  }

  /** When a repeating to-do is due again. `day` keeps "the 31st" from drifting to the 28th after February. */
  function nextDue(date, repeat, day, today) {
    if (repeat === 'monthly') {
      const d = fromIso(date);
      return iso(inMonth(d.getFullYear(), d.getMonth() + 1, day || d.getDate()));
    }
    // Daily things missed for a week shouldn't come back seven times
    const after = STEP[repeat] === 1 && today > date ? today : date;
    return occurrences({ date, repeat }, iso(addDays(fromIso(after), 1)), iso(addDays(fromIso(after), 20)))[0];
  }

  // ------------------------------------------------------------------ @names
  /** Splits a message into pieces: [{ text, ids }], where ids are the people a piece names. */
  function mentions(text, users) {
    const names = [['everyone', 'all', 'team'].map((n) => [n, users.map((u) => u.id)]), users.flatMap((u) => [...new Set([u.name, u.name.split(' ')[0], u.name.replace(/\s/g, '')])].map((n) => [n.toLowerCase(), [u.id]]))].flat();
    const out = [];
    let plain = 0;
    for (let i = text.indexOf('@'); i !== -1; i = text.indexOf('@', i + 1)) {
      if (i > 0 && /[\p{L}\d_.]/u.test(text[i - 1])) continue; // part of an email address
      const after = text.slice(i + 1).toLowerCase();
      const hits = names.filter(([n]) => n && after.startsWith(n) && !/^[\p{L}\d_]/u.test(after.slice(n.length)));
      if (!hits.length) continue;
      const length = Math.max(...hits.map(([n]) => n.length));
      if (i > plain) out.push({ text: text.slice(plain, i) });
      plain = i + 1 + length;
      out.push({ text: text.slice(i, plain), ids: [...new Set(hits.filter(([n]) => n.length === length).flatMap(([, ids]) => ids))] });
      i = plain - 1;
    }
    if (plain < text.length) out.push({ text: text.slice(plain) });
    return out;
  }

  function realDate(year, month, day) {
    const d = new Date(year, month, day);
    return d.getMonth() === month && d.getDate() === day ? d : null;
  }
  // A day and month with no year means the next time that date comes round
  function comingDate(now, month, day, year) {
    if (year) return realDate(year < 100 ? 2000 + year : year, month, day);
    const d = realDate(now.getFullYear(), month, day);
    return d && d < addDays(now, 0) ? realDate(now.getFullYear() + 1, month, day) : d;
  }

  // Each rule returns a Date (or null to refuse), and its words are removed from the title
  function dateRules(now, dayFirst) {
    const monthOf = (word) => MONTHS.findIndex((m) => m.startsWith(word.toLowerCase().slice(0, 3)));
    const weekday = (name, next) => {
      const target = DAYS.findIndex((d) => d.startsWith(name.toLowerCase().slice(0, 3)));
      const ahead = (target - now.getDay() + 7) % 7 || 7;
      const toSunday = (7 - now.getDay()) % 7;
      return addDays(now, next && ahead <= toSunday ? ahead + 7 : ahead);
    };
    return [
      [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => realDate(+m[1], +m[2] - 1, +m[3])],
      [/\bday after tomorrow\b/, () => addDays(now, 2)],
      [/\b(?:tomorrow|tmrw|tmr|tomorow)\b/, () => addDays(now, 1)],
      [/\b(?:today|tonight)\b/, () => addDays(now, 0)],
      [/\bin (\d{1,3}|a|an|one|two|three) (day|week|month)s?\b/, (m) => {
        const n = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1].toLowerCase()] || +m[1];
        if (/month/i.test(m[2])) {
          const last = new Date(now.getFullYear(), now.getMonth() + n + 1, 0).getDate();
          return new Date(now.getFullYear(), now.getMonth() + n, Math.min(now.getDate(), last));
        }
        return addDays(now, /week/i.test(m[2]) ? n * 7 : n);
      }],
      [/\bnext week\b/, () => addDays(now, ((1 - now.getDay() + 7) % 7) || 7)],
      [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b(?:,? (\\d{4})\\b)?`), (m) => comingDate(now, monthOf(m[2]), +m[1], +m[3])],
      [new RegExp(`\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,? (\\d{4})\\b)?`), (m) => comingDate(now, monthOf(m[1]), +m[2], +m[3])],
      [/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/, (m) => {
        const [day, month] = dayFirst ? [+m[1], +m[2]] : [+m[2], +m[1]];
        return month >= 1 && month <= 12 ? comingDate(now, month - 1, day, +m[3]) : null;
      }],
      [/\b(next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/, (m) => weekday(m[2], m[1])],
      // Short names are also ordinary words ("sat", "sun", "wed"), so they need a lead-in
      [/\b(?:on|by|due|before|(next)) (sun|mon|tues?|wed|thurs?|fri|sat)\b/, (m) => weekday(m[2], m[1])],
    ];
  }

  // "every monday", "every 2 weeks", "on the 1st of every month"
  function takeRepeat(text, now) {
    const onDay = (day) => {
      for (let n = 0; n < 12; n += 1) {
        const d = new Date(now.getFullYear(), now.getMonth() + n, day);
        if (d.getDate() === day && d >= addDays(now, 0)) return iso(d);
      }
      return '';
    };
    const weekday = (name) => iso(addDays(now, (DAYS.indexOf(name.toLowerCase()) - now.getDay() + 7) % 7));
    const DAY = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
    const rules = [
      [/\bevery (?:other|second|2|two) weeks?\b/i, () => ['biweekly', '']],
      [new RegExp(`\\b(?:on )?every (?:other|second) ${DAY}\\b`, 'i'), (m) => ['biweekly', weekday(m[1])]],
      [new RegExp(`\\b(?:on )?(?:every|each) ${DAY}s?\\b`, 'i'), (m) => ['weekly', weekday(m[1])]],
      [/\b(?:every|each) (?:weekday|work(?:ing)? ?day)\b/i, () => ['weekdays', '']],
      [/\b(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)? of (?:every|each|the) month\b/i, (m) => (+m[1] >= 1 && +m[1] <= 31 ? ['monthly', onDay(+m[1])] : null)],
      [/\b(?:every|each) month(?: on (?:the )?(\d{1,2})(?:st|nd|rd|th)?)?\b/i, (m) => (!m[1] || (+m[1] >= 1 && +m[1] <= 31) ? ['monthly', m[1] ? onDay(+m[1]) : ''] : null)],
      [/\b(?:every|each) week\b/i, () => ['weekly', '']],
      [/\bevery ?day\b/i, () => ['daily', '']],
    ];
    for (const [re, read] of rules) {
      const m = text.match(re);
      const found = m && read(m);
      if (found) return { repeat: found[0], date: found[1], rest: text.replace(m[0], ' ') };
    }
    return { repeat: '', date: '', rest: text };
  }

  // "3-4pm", "2pm to 4pm", "10:30-11:30"
  function takeRange(text) {
    const m = text.match(/(?:\b(?:at|from|between)\s+)?\b(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)?\s?(?:-|–|to|until|till|and)\s?(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)?\b/i);
    if (!m) return null;
    const [, h1, m1, half1, h2, m2, half2] = m;
    if (!half1 && !half2 && !(m1 && m2)) return null; // "3-4 people" is not a time
    const at = (h, min, half) => {
      if (+(min || 0) > 59 || (half ? +h < 1 || +h > 12 : +h > 23)) return NaN;
      return (half ? (+h % 12) + (/p/i.test(half) ? 12 : 0) : +h) * 60 + +(min || 0);
    };
    const end = at(h2, m2, half2 || half1);
    let start = at(h1, m1, half1 || half2);
    if (!half1 && start >= end) start = at(h1, m1, 'am'); // "11-1pm" starts in the morning
    if (half1 && half2 && end < start) return { time: clockOf(start), endTime: '', rest: text.replace(m[0], ' ') }; // past midnight
    if (!(end > start)) return null;
    return { time: clockOf(start), endTime: clockOf(end), rest: text.replace(m[0], ' ') };
  }

  function takeTime(text) {
    const range = takeRange(text);
    if (range) return range;
    const found = takeStart(text);
    const long = found.time && found.rest.match(/\bfor (\d+(?:\.5)?|an?|half an) (hours?|hrs?|minutes?|mins?)\b/i);
    if (!long) return { ...found, endTime: '' };
    const n = /^half/i.test(long[1]) ? 0.5 : /^an?$/i.test(long[1]) ? 1 : +long[1];
    return { time: found.time, endTime: clockOf(minutesOf(found.time) + Math.round(n * (/^h/i.test(long[2]) ? 60 : 1))), rest: found.rest.replace(long[0], ' ') };
  }

  function takeStart(text) {
    const rules = [
      [/(?:\b(?:at|from|by)\s+)?\b(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm|a\.m\.|p\.m\.)(?![a-z])/i, (m) => {
        const h = +m[1];
        return h >= 1 && h <= 12 ? [(h % 12) + (/^p/i.test(m[3]) ? 12 : 0), +(m[2] || 0)] : null;
      }],
      [/(?:\b(?:at|from|by)\s+)?\b([01]?\d|2[0-3]):([0-5]\d)\b/i, (m) => [+m[1], +m[2]]],
      [/\b(?:at )?noon\b/i, () => [12, 0]],
      // "at 3" is the afternoon, "at 9" is the morning
      [/\bat (\d{1,2})(?=$|[\s,.!?])(?!\s*(?:%|percent|people|items))/i, (m) => (+m[1] >= 1 && +m[1] <= 12 ? [+m[1] < 8 ? +m[1] + 12 : +m[1], 0] : null)],
    ];
    for (const [re, read] of rules) {
      const m = text.match(re);
      const time = m && read(m);
      if (time && time[1] < 60) return { time: `${pad(time[0])}:${pad(time[1])}`, rest: text.replace(m[0], ' ') };
    }
    return { time: '', rest: text };
  }

  function takeDate(text, now, dayFirst) {
    for (const [re, read] of dateRules(now, dayFirst)) {
      const full = new RegExp(LEAD + re.source, 'i');
      const m = text.match(full);
      if (!m) continue;
      const date = read(m);
      if (date && /\d\s?(?:to|until|and|-|–)\s?$/i.test(text.slice(0, m.index))) return { date: '', rest: text }; // "3 to 5 January" is a stretch of days, not a deadline
      if (date) return { date: iso(date), rest: text.replace(m[0], ' ') };
    }
    return { date: '', rest: text };
  }

  function takeAmount(text) {
    const bill = text.match(new RegExp(`\\b(?:bill|invoice|fee|fees|rent|subscription|salary|refund)\\b(?:\\s+(?:of|for))?\\s+${NUMBER}\\s*$`, 'i'));
    if (bill) return { amount: Number(bill[1].replace(/,/g, '')) * (/k/i.test(bill[2] || '') ? 1000 : /lakh/i.test(bill[2] || '') ? 100000 : 1), flow: /refund/i.test(bill[0]) ? 'income' : 'expense', rest: text.replace(new RegExp(`${NUMBER}\\s*$`, 'i'), ' ') };
    const past = text.match(/\b(paid|spent|bought|received|earned|sold|got paid)\b/i);
    const money = text.match(new RegExp(`${CURRENCY}\\s?${NUMBER}`, 'i'))
      || (past && (text.match(new RegExp(`\\b(?:paid|spent|received|earned)\\s+${NUMBER}`, 'i')) || text.match(new RegExp(`\\bfor\\s+${NUMBER}\\s*$`, 'i')) || text.match(new RegExp(`\\s${NUMBER}\\s*$`, 'i'))));
    if (!money) return { amount: 0, flow: '', rest: text };
    const amount = Number(money[1].replace(/,/g, '')) * (/k/i.test(money[2] || '') ? 1000 : /lakh/i.test(money[2] || '') ? 100000 : 1);
    const flow = past ? (/received|earned|sold|got paid/i.test(past[0]) ? 'income' : 'expense') : '';
    const figure = money[0].replace(/^\s*(paid|spent|received|earned|for)\b/i, '');
    return { amount, flow, rest: text.replace(figure, ' ') };
  }

  function tidy(text, fallback) {
    let t = text.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
    let before;
    do {
      before = t;
      t = t.replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '').replace(/\s(?:at|on|by|due|for|from|before|until|and|to)$/i, '');
    } while (t !== before);
    t = t || fallback;
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  // "Move investor call to Wednesday 5pm" changes the event that's already there
  function takeMove(text, events, now, dayFirst) {
    const m = text.match(/^(?:move|reschedule|shift|push|postpone)\s+(?:the |my |our )?(.+?)\s+(?:from .+? )?(?:to|until)\s+(.+)$/i);
    if (!m) return null;
    const d = takeDate(m[2], now, dayFirst);
    const t = takeTime(d.rest);
    if ((!d.date && !t.time) || tidy(t.rest, '')) return null;
    const words = m[1].toLowerCase().split(/\s+/);
    const event = events.find((e) => words.every((w) => e.title.toLowerCase().includes(w)));
    if (!event) return null;
    const time = t.time || event.time;
    const length = event.endTime ? minutesOf(event.endTime) - minutesOf(event.time) : 0;
    return { type: 'event', title: event.title, moveId: event.id, moveFrom: event.date, date: d.date || event.date, time, endTime: t.endTime || (length > 0 ? clockOf(minutesOf(time) + length) : ''), repeat: '' };
  }

  /**
   * parse('Call Sam tomorrow at 3pm', { now, users, events, dayFirst })
   * -> { type: 'note'|'todo'|'event'|'money', title, points, date, time, endTime, repeat, moveId, priority, assigneeId, amount, flow }
   */
  function parse(input, { now = new Date(), users = [], events = [], dayFirst = true } = {}) {
    const lines = String(input || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const out = { type: 'note', title: lines[0] || '', points: lines.slice(1), date: '', time: '', endTime: '', repeat: '', moveId: '', priority: 'medium', assigneeId: '', amount: 0, flow: 'expense' };
    if (!lines.length || lines.length > 1) return out;

    let text = lines[0];
    let forced = '';
    const prefix = text.match(/^(note|to-?do|task|event|meeting)\s*:\s*/i);
    if (prefix) {
      forced = { note: 'note', event: 'event', meeting: 'event' }[prefix[1].toLowerCase()] || 'todo';
      text = text.slice(prefix[0].length);
      if (!text) return out;
      if (forced === 'note') return { ...out, title: tidy(text, lines[0]) };
    }
    const move = forced ? null : takeMove(text, events, now, dayFirst);
    if (move) return { ...out, ...move };
    const asked = /^(?:please\s+)?(?:remind me to|remember to|don'?t forget to|i need to|i have to|need to|must)\s+/i.exec(text);
    if (asked) text = text.slice(asked[0].length);

    const urgent = text.match(/(?:^|\s)(?:!(high|low|medium)\b|(high|low) priority\b|(urgent(?:ly)?|asap)\b)[:,]?/i);
    let priority = 'medium';
    if (urgent) {
      priority = urgent[3] ? 'high' : (urgent[1] || urgent[2]).toLowerCase();
      text = text.replace(urgent[0], ' ');
    }
    let assigneeId = '';
    const at = text.match(/(?:\bfor\s+)?(?:^|\s)@([\p{L}\d_.-]+)/iu);
    if (at) {
      const name = at[1].toLowerCase();
      const user = users.find((u) => u.name.toLowerCase().split(' ')[0] === name) || users.find((u) => u.name.toLowerCase().replace(/\s/g, '').startsWith(name));
      if (user) {
        assigneeId = user.id;
        text = text.replace(at[0], ' ');
      }
    }

    // "Ravi to finish the pricing page" gives it to Ravi
    const giving = !assigneeId && text.match(/^([\p{L}]+) to ([a-z]+)\b/iu);
    if (giving && ACTIONS.has(giving[2].toLowerCase())) {
      const user = users.find((u) => u.name.toLowerCase().split(' ')[0] === giving[1].toLowerCase());
      if (user) {
        assigneeId = user.id;
        text = text.slice(giving[1].length + 4);
      }
    }

    const again = takeRepeat(text, now);
    // The date goes first, so "25 Dec" is never read as money or a time
    const d = again.date ? again : takeDate(again.rest, now, dayFirst);
    const t = takeTime(d.rest);
    const m = takeAmount(t.rest);
    const firstWord = (text.trim().match(/^[a-z]+(?!\s+(?:is|was|are|were|went|feels|felt|looks|has|had)\b)/i) || [''])[0].toLowerCase();
    const past = /^(?:we |i )?(?:got|had|met|finished|shipped|launched|signed|did|talked|spoke)\b/i.test(text.trim()); // already happened: worth noting, not doing
    let type = 'note';
    if (forced) type = forced;
    else if (m.amount > 0 && m.flow && !ACTIONS.has(firstWord) && !again.repeat && !(d.date > iso(now))) type = 'money'; // still to be paid is a to-do
    else if (past && !asked && !assigneeId) return { ...out, title: lines[0] };
    else if (t.time) type = 'event';
    else if (d.date || asked || urgent || assigneeId || ACTIONS.has(firstWord)) type = 'todo';

    const rest = type === 'money' ? m.rest.replace(/\b(?:i\s+)?(?:got paid|paid|spent|received|earned)\b/i, ' ').replace(/^\s*(?:for|on|from|to)\s+/i, '') : t.rest;
    let date = d.date;
    let words = rest;
    if (type === 'money' && /\byesterday\b/i.test(words)) {
      date = iso(addDays(now, -1));
      words = words.replace(/\byesterday\b/i, ' ');
    }
    if (type === 'event' && !date) {
      // A time that has already passed today means tomorrow
      const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      date = iso(addDays(now, t.time && t.time <= clock ? 1 : 0));
    }
    const repeat = type === 'event' || type === 'todo' || type === 'note' ? again.repeat : '';
    if (repeat && !date && type !== 'note') date = iso(addDays(now, 0));
    if (repeat === 'weekdays' && date) while ([0, 6].includes(fromIso(date).getDay())) date = iso(addDays(fromIso(date), 1));
    return { ...out, type, title: type === 'note' ? lines[0] : tidy(words, lines[0]), date, time: t.time, endTime: t.endTime, repeat, priority, assigneeId, amount: m.amount, flow: m.flow || 'expense' };
  }

  return { parse, iso, addDays, fromIso, REPEATS, occurrences, nextDue, mentions };
});
