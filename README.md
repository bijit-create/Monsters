<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/82721c81-c7c5-4c0d-837e-e872bb3272c0

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key.
   The key is only ever read by the serverless function in `api/gemini.ts`; it is
   never bundled into the browser.
3. Run the app with the Vercel CLI so `/api/gemini` is served locally:
   `npx vercel dev`
   (Alternatively run `npx vercel dev --listen 3001` in one terminal and
   `npm run dev` in another; Vite proxies `/api` to port 3001.)
