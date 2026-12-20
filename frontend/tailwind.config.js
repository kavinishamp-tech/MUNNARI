/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          950: '#050A14',
          900: '#0A1224',
          850: '#0E1930',
          800: '#13203B',
          700: '#1D2F52',
          600: '#2A416E',
        },
        signal: {
          red: '#FF3B30',
          amber: '#FFB020',
          yellow: '#FFD60A',
          green: '#16C784',
          cyan: '#22D3EE',
          sim: '#A78BFA',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
