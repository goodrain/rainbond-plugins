import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// The Console proxies one AMD entry. Keep the React 18 app and its styles
// inside its own document while the wrapper uses the host's React protocol.
function rainbondPluginEntry(): Plugin {
  return {
    name: "rainbond-plugin-entry",
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(item => item.type === "chunk" && item.isEntry);
      if (!entry || entry.type !== "chunk" || Object.keys(bundle).length !== 1) {
        this.error("Rainbond plugin must contain one self-contained JavaScript entry");
      }
      const html = '<!doctype html><html><head><meta charset="utf-8"></head>'
        + '<body style="margin:0"><div id="root"></div><script>'
        + entry.code.replace(/<\/script/gi, "<\\/script") + '</script></body></html>';
      entry.code = 'define(["exports","react","xu-demo-data"],function(exports,React,host){'
        + 'function PipelinePage(props){props=props||{};var base=props.baseInfo||{};'
        + 'var routeQuery=typeof location!=="undefined"?(location.hash.indexOf("?")>=0?location.hash.slice(location.hash.indexOf("?")+1):location.search):"";'
        + 'var routeRegion=typeof URLSearchParams!=="undefined"?new URLSearchParams(routeQuery).get("regionName")||"":"";'
        + 'var region=base.region_name||props.regionName||routeRegion||(props.globalUtile&&typeof props.globalUtile.getCurrRegionName==="function"?props.globalUtile.getCurrRegionName():"");'
        + 'var routeEnterprise=typeof location!=="undefined"?(location.hash.match(/\\/enterprise\\/([A-Za-z0-9_-]+)/)||[])[1]||"":"";'
        + 'var enterprise=base.enterprise_id||(base.currentUser&&base.currentUser.enterprise_id)||routeEnterprise;'
        + 'return React.createElement("iframe",{title:"流水线",key:enterprise+":"+region,"data-region-name":region,"data-enterprise-id":enterprise,srcDoc:'
        + JSON.stringify(html)
        + ',style:{display:"block",width:"100%",height:"calc(100vh - 120px)",border:0}});}'
        + 'var plugin=new host.RainbondRootPagePlugin().setRootPage(PipelinePage).addOtherPage(PipelinePage);'
        + 'plugin.viewPages={Platform:PipelinePage};exports.plugin=plugin;});';
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), mode === "development" && componentTagger(), mode === "plugin" && rainbondPluginEntry()].filter(Boolean),
  publicDir: mode === "plugin" ? false : "public",
  build: mode === "plugin" ? {
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rollupOptions: {
      input: path.resolve(__dirname, "src/plugin-entry.tsx"),
      output: { format: "iife", entryFileNames: "main.js", inlineDynamicImports: true },
    },
  } : undefined,
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
