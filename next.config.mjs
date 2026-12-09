/** @type {import('next').NextConfig} */
const nextConfig = {
  // The commit this build came from, baked into the page code. UpdateWatcher compares it with the live
  // deploy (/api/version) and reloads an open tab after a new deploy, so nobody keeps an old page.
  env: { NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA || "dev" },
}
export default nextConfig
