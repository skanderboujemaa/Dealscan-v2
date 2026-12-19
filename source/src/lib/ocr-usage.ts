/** Only explicit provider usage is recorded. No guessed tokens or tariffs. */
export type OcrUsage = { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };
export function extractOcrUsage(event: unknown): OcrUsage | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as Record<string, unknown>;
  if(e['type'] !== 'response.completed' || !e['response'] || typeof e['response'] !== 'object') return null;
  const u = (e['response'] as Record<string,unknown>)['usage'];
  if(!u || typeof u !== 'object') return null;
  const v = u as Record<string,unknown>;
  const token = (n:unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  const result = {inputTokens:token(v['input_tokens']),outputTokens:token(v['output_tokens']),totalTokens:token(v['total_tokens'])};
  return Object.values(result).some(n=>n!==null) ? result : null;
}
