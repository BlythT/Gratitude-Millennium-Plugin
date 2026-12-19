// A backend function that returns JSON text. Millennium hands a packed plugin the parsed value;
// an unpacked plugin got the text. Both are read here. Throws on text that isn't JSON.
export function fromBackendJson<T = any>(value: unknown): T | null {
	if (value === null || value === undefined || value === '') return null;
	if (typeof value === 'string') return JSON.parse(value) as T;
	return value as T;
}
