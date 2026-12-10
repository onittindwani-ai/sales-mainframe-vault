// Deterministic opt-out detection. Runs before any AI call, booking check or
// outreach window check, so a STOP is recorded at any hour.
const OPT_OUT = /^(please\s+)?(stop|stop ?all|unsubscribe( me)?|cancel|end|quit|opt[\s-]?out|remove me|take me off( your list)?|stop (texting|messaging|emailing|calling|contacting)( me)?)(\s+please)?[\s.!]*$/i;

/** SMS: the whole message must be an opt-out. */
export function isOptOutSms(text: string): boolean {
  return OPT_OUT.test(text.trim());
}

/** Email: only the first line the sender typed counts, so quoted footers are ignored. */
export function isOptOutEmail(text: string): boolean {
  const first = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('>'));
  return !!first && OPT_OUT.test(first);
}
