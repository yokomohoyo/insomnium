// JSON read so that it's written back with the numbers it had. JSON.parse
// makes 12345678901234567890 into 12345678901234567000: past what a double
// holds, a number is kept as its own text instead (JSON.rawJSON), which
// JSON.stringify writes as it was. Any other is a number, as ever.
interface PreciseJSON {
  parse: (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown;
  rawJSON: (text: string) => unknown;
  isRawJSON: (value: unknown) => boolean;
}
const precise = JSON as unknown as PreciseJSON;

// a double holds any 15 digits, and not every 16
const DIGITS = 15;
const digits = (source: string) => source.replace(/e.*$/i, '').replace(/\D/g, '').replace(/^0+/, '').length;

export const parseJson = (text: string) => precise.parse(text, (_key, value, context) =>
  typeof value === 'number' && context?.source && (digits(context.source) > DIGITS && !Number.isSafeInteger(value) || !Number.isFinite(value))
    ? precise.rawJSON(context.source)
    : value);

// a number kept as its text: a value, though it's an object to typeof
export const isRawNumber = (value: unknown) => precise.isRawJSON(value);
