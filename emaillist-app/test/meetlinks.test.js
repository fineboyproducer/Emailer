"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanMeetUrl, upcomingLives } = require("../src/live/meetlinks");

test("meet link validation accepts Google Meet links only", () => {
  assert.equal(cleanMeetUrl("  https://meet.google.com/abc-defg-hij "), "https://meet.google.com/abc-defg-hij");
  assert.equal(cleanMeetUrl("https://meet.google.com/abc-defg-hij?authuser=0"), "https://meet.google.com/abc-defg-hij?authuser=0");
  for (const bad of ["", "meet.google.com/abc", "http://meet.google.com/abc-defg-hij", "https://evil.com/meet.google.com/abc", "https://meet.google.com/", "javascript:alert(1)"]) {
    assert.equal(cleanMeetUrl(bad), null, bad);
  }
});

test("upcoming lives are the next four Fridays, the first one is not past", () => {
  const WAT = (s) => Date.parse(s + "+01:00");
  assert.deepEqual(upcomingLives(WAT("2026-12-05T13:00:00"), 3).map((l) => l.date), ["2026-12-11", "2026-12-18", "2026-12-25"]);
  assert.equal(upcomingLives(WAT("2026-12-04T12:00:00"), 1)[0].date, "2026-12-04");
  assert.equal(upcomingLives(WAT("2026-12-04T22:30:00"), 1)[0].date, "2026-12-11", "after the live ends it moves to next week");
});
