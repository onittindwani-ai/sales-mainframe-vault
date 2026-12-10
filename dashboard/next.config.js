/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'assets.example.com',
        pathname: '/**',
      },
    ],
  },
  // Ensure proper build configuration
  poweredByHeader: false,
  reactStrictMode: true,
}

module.exports = nextConfig
