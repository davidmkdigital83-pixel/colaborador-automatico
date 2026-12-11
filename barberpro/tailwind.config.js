/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: "#0f0f14",
        card: "#1c1c26",
        border: "#2a2a38",
        text: "#e8e8ef",
        accent: "#2f9bff",
        success: "#34d399",
      },
    },
  },
  plugins: [],
};
