/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  images: { unoptimized: true },
  reactStrictMode: true,
  webpack: (config, { webpack, isServer }) => {
    config.resolve = config.resolve || {};
    config.resolve.fallback = {
      ...config.resolve.fallback,
      buffer: 'buffer',
      crypto: false,
      stream: false,
      path: false,
      fs: false,
      os: false,
      util: false,
      url: false,
      http: false,
      https: false,
      net: false,
      tls: false,
      zlib: false,
      querystring: false,
      events: false,
      child_process: false,
      worker_threads: false,
    };
    if (!isServer) {
      config.plugins = config.plugins || [];
      config.plugins.push(
        new webpack.ProvidePlugin({
          Buffer: ['buffer', 'Buffer'],
          process: 'process/browser',
        }),
      );
    }
    return config;
  },
};

export default nextConfig;
