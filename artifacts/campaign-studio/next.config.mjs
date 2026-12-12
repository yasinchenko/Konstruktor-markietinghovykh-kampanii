/** @type {import('next').NextConfig} */
const devHosts = [process.env.REPLIT_DEV_DOMAIN, process.env.REPLIT_DOMAINS?.split(",")]
  .flat()
  .filter(Boolean);

const nextConfig = {
  reactStrictMode: true,
  // A game token is a participant access secret, not an ordinary public slug.
  logging: { incomingRequests: { ignore: [/^\/game\//] } },
  transpilePackages: ["@workspace/api-client-react"],
  allowedDevOrigins: ["127.0.0.1", "localhost", "*.replit.dev", "*.repl.co", "*.picard.replit.dev", "*.spock.replit.dev", ...devHosts],
};

export default nextConfig;
