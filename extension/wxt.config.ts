import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "Job Assistant",
    description: "Score job fit, tailor your resume and cover letter, and autofill applications.",
    permissions: ["storage", "sidePanel", "scripting", "activeTab", "tabs"],
    // Needed to read job pages and fill application forms (including embedded iframes).
    host_permissions: ["<all_urls>"],
    action: { default_title: "Open Job Assistant" },
  },
});
