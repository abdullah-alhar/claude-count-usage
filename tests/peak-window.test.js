'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const {
	PEAK_START_HOUR_PT,
	PEAK_END_HOUR_PT,
	PEAK_TIMEZONE,
	isPeakHour,
} = require(path.join(__dirname, '..', 'content-components', 'ui_dataclasses.js'));

function checkCases(cases) {
	for (const [iso, expected] of cases) {
		assert.equal(isPeakHour(new Date(iso)), expected, `${iso} should be ${expected ? 'peak' : 'not peak'}`);
	}
}

test('peak window constants match the Pacific-time rule', () => {
	assert.equal(PEAK_START_HOUR_PT, 5);
	assert.equal(PEAK_END_HOUR_PT, 11);
	assert.equal(PEAK_TIMEZONE, 'America/Los_Angeles');
});

test('winter Monday uses PST offsets: 05:00-11:00 Pacific', () => {
	checkCases([
		['2026-12-21T12:59:00Z', false],
		['2026-12-21T13:00:00Z', true],
		['2026-12-21T18:59:00Z', true],
		['2026-12-21T19:00:00Z', false],
	]);
});

test('summer Monday uses PDT offsets: 05:00-11:00 Pacific', () => {
	checkCases([
		['2026-07-20T11:59:00Z', false],
		['2026-07-20T12:00:00Z', true],
		['2026-07-20T17:59:00Z', true],
		['2026-07-20T18:00:00Z', false],
	]);
});

test('Saturday and Sunday are never peak', () => {
	checkCases([
		['2026-12-19T13:00:00Z', false],
		['2026-12-19T14:00:00Z', false],
		['2026-12-20T13:00:00Z', false],
		['2026-12-20T14:00:00Z', false],
		['2026-07-18T13:00:00Z', false],
		['2026-07-18T14:00:00Z', false],
		['2026-07-19T13:00:00Z', false],
		['2026-07-19T14:00:00Z', false],
	]);
});

test('DST boundaries: Sundays are not peak and Mondays follow the new offset', () => {
	checkCases([
		// Fall back: Sunday 2026-11-01
		['2026-11-01T13:00:00Z', false],
		['2026-11-01T14:00:00Z', false],
		// Monday after fall back is PST
		['2026-11-02T12:59:00Z', false],
		['2026-11-02T13:00:00Z', true],
		['2026-11-02T18:59:00Z', true],
		['2026-11-02T19:00:00Z', false],
		// Spring forward: Sunday 2026-03-08
		['2026-03-08T13:00:00Z', false],
		['2026-03-08T14:00:00Z', false],
		// Monday after spring forward is PDT
		['2026-03-09T11:59:00Z', false],
		['2026-03-09T12:00:00Z', true],
		['2026-03-09T17:59:00Z', true],
		['2026-03-09T18:00:00Z', false],
		// 2027 spring forward (2027-03-14) -> Monday 2027-03-15 is PDT
		['2027-03-15T11:59:00Z', false],
		['2027-03-15T12:00:00Z', true],
		['2027-03-15T17:59:00Z', true],
		['2027-03-15T18:00:00Z', false],
		// 2027 fall back (2027-11-07) -> Monday 2027-11-08 is PST
		['2027-11-08T12:59:00Z', false],
		['2027-11-08T13:00:00Z', true],
		['2027-11-08T18:59:00Z', true],
		['2027-11-08T19:00:00Z', false],
	]);
});

test('exact 05:00 PT and 11:00 PT boundaries in both PST and PDT', () => {
	checkCases([
		// PST (UTC-8)
		['2026-12-21T12:59:59Z', false], // 04:59:59
		['2026-12-21T13:00:00Z', true],  // 05:00:00
		['2026-12-21T18:59:59Z', true],  // 10:59:59
		['2026-12-21T19:00:00Z', false], // 11:00:00
		// PDT (UTC-7)
		['2026-07-20T11:59:59Z', false], // 04:59:59
		['2026-07-20T12:00:00Z', true],  // 05:00:00
		['2026-07-20T17:59:59Z', true],  // 10:59:59
		['2026-07-20T18:00:00Z', false], // 11:00:00
	]);
});

test('invalid date and NaN return false without throwing', () => {
	for (const input of [new Date('not a date'), new Date(NaN), NaN, 'not-a-date', null, undefined]) {
		assert.doesNotThrow(() => isPeakHour(input));
		assert.equal(isPeakHour(input), false, `input ${String(input)}`);
	}
});

test('shared source and generated content script stay in sync', async () => {
	globalThis.chrome = globalThis.chrome || {
		storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve({}) } },
	};
	globalThis.browser = globalThis.chrome;
	const shared = await import('../shared/dataclasses.js');
	assert.equal(shared.PEAK_START_HOUR_PT, PEAK_START_HOUR_PT);
	assert.equal(shared.PEAK_END_HOUR_PT, PEAK_END_HOUR_PT);
	assert.equal(shared.PEAK_TIMEZONE, PEAK_TIMEZONE);
	for (const iso of ['2026-12-21T12:59:59Z', '2026-12-21T13:00:00Z', '2026-07-20T17:59:59Z', '2026-07-20T18:00:00Z']) {
		const date = new Date(iso);
		assert.equal(shared.isPeakHour(date), isPeakHour(date), iso);
	}
});
