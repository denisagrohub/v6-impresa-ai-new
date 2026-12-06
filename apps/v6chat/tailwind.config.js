/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          navy: '#1a2744',
          navyDeep: '#131c33',
          terracotta: '#c85a3a',
          orange: '#dd6b20',
          orangeSoft: '#f6ad55',
          sand: '#fafafa',
          card: '#ffffff',
          border: '#e5e7eb',
          text: '#0f172a',
          muted: '#64748b',
        },
      },
      boxShadow: {
        panel: '0 1px 3px rgba(26,39,68,0.10)',
        hover: '0 6px 20px rgba(26,39,68,0.12)',
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
