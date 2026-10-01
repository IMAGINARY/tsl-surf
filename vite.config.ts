import { defineConfig } from "vite";

export default defineConfig({
  server: { port: 5173, open: true },
  base: "",
  build: {
    target: "esnext",
    sourcemap: true,
    rolldownOptions: {
      input: {
        index: "index.html",
        basic: "basic.html",
      },
      output: {
        codeSplitting: {
          groups: [{ name: "vendor", test: /node_modules/ }],
        },
      },
    },
  },
});
