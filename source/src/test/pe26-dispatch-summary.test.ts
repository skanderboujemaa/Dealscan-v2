import { describe, expect, it } from 'vitest';
import { parseDispatchSummary, parseStoredOcrUsage } from '@/lib/pe26-dispatch-summary';
const row = {provider:'scavio',state:'uncertain',attempts:1,reserved:2,charged:null};
describe('PE26 dispatch summary', () => {
  it('preserves unknown billing as null', () => expect(parseDispatchSummary([row])).toEqual([row]));
  it('accepts empty results', () => expect(parseDispatchSummary([])).toEqual([]));
  it('rejects invalid shape', () => expect(parseDispatchSummary({})).toBeNull());
  it('rejects invalid monetary values', () => expect(parseDispatchSummary([{...row,charged:-1}])).toBeNull());
  it('rejects invalid count', () => expect(parseDispatchSummary([{...row,attempts:1.5}])).toBeNull());
  it('returns only explicit serializable fields', () => expect(parseDispatchSummary([{...row,extra:'ignored'}])).toEqual([row]));
});

describe('PE26 stored OCR telemetry', () => {
  it('preserves explicit token counters', () => expect(parseStoredOcrUsage({inputTokens:10,outputTokens:5,totalTokens:15})).toEqual({inputTokens:10,outputTokens:5,totalTokens:15}));
  it('keeps missing counters unknown', () => expect(parseStoredOcrUsage({inputTokens:0})).toEqual({inputTokens:0,outputTokens:null,totalTokens:null}));
  it('rejects invalid counters', () => expect(parseStoredOcrUsage({inputTokens:-1,outputTokens:1.2,totalTokens:'5'})).toBeNull());
  it('rejects a non-object', () => expect(parseStoredOcrUsage(null)).toBeNull());
});
