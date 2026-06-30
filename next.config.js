/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
  // Next 15+: stable, top-level. Tells Next.js to leave these packages as
  // real node_modules imports at runtime rather than bundling them.
  //   - pdfkit:         reads .afm font metric files from disk at runtime
  //   - playwright:     loads browser binaries from disk
  //   - playwright-core: same; also pulls in Node built-ins like `net`
  //     which webpack can't bundle for non-Node targets
  serverExternalPackages: ["pdfkit", "playwright", "playwright-core"],
};

module.exports = nextConfig;
