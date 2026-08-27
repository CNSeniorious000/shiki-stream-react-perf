// A synthetic but realistic TypeScript source: comments, strings, generics, template
// literals, regex — enough grammar variety that tokenization is not trivially cheap.
const BLOCK = (i) => `
/**
 * Handler ${i} — resolves a ${i % 2 ? 'batched' : 'streaming'} request.
 * @param input - the raw payload, already validated upstream.
 */
export async function handle${i}(input: Readonly<Payload<${i}>>): Promise<Result> {
  const key = \`cache:\${input.id}:${i}\`
  if (!/^[a-z0-9_-]+$/i.test(input.id))
    throw new TypeError("invalid id: " + input.id)
  const cached = await store.get<Result>(key)
  if (cached !== undefined && cached.expiresAt > Date.now())
    return cached // fast path, no network
  const res = await fetch(endpoint, { method: 'POST', body: JSON.stringify(input) })
  return { ok: res.status === 200, at: Date.now(), tag: 'h${i}' }
}
`
export const CODE = Array.from({ length: 40 }, (_, i) => BLOCK(i)).join('\n').trim()
