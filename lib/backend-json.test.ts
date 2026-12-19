import { describe, it, expect } from 'vitest';
import { fromBackendJson } from './backend-json';

describe('fromBackendJson', () => {
	it('reads JSON text', () => {
		expect(fromBackendJson('{"gifts":[1]}')).toEqual({ gifts: [1] });
	});

	it('passes on a value Millennium already parsed', () => {
		const parsed = { gifts: [1] };
		expect(fromBackendJson(parsed)).toBe(parsed);
		expect(fromBackendJson([])).toEqual([]);
	});

	it('is null for nothing', () => {
		expect(fromBackendJson('')).toBeNull();
		expect(fromBackendJson(null)).toBeNull();
		expect(fromBackendJson(undefined)).toBeNull();
	});

	it('throws on text that is not JSON', () => {
		expect(() => fromBackendJson('{"gifts":')).toThrow();
	});
});
