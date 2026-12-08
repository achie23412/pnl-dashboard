import { createClient } from "@supabase/supabase-js"

// Never let Next.js keep database answers in its server cache: a setting saved a second ago must
// show everywhere at once (the cache made Store Settings show an old, empty list).
const freshFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store" })

export function getPublicClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { fetch: freshFetch } },
  )
}

export function getServiceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_KEY!,
    { global: { fetch: freshFetch } },
  )
}
