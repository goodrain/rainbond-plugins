# Rainbond VM Host Device Guidance Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a shared documentation drawer that helps platform administrators understand and configure PCI and USB host device passthrough from the Rainbond VM settings page.

**Architecture:** Keep all guidance content in the existing frontend page so the feature remains static, fast, and independent of backend changes. Use two header entry points that open one shared drawer and switch between PCI and USB chapters based on the clicked card.

**Tech Stack:** React 16.8 class component, Antd 5, react-intl-universal, LESS, webpack

---

## Chunk 1: Guidance Content and State

### Task 1: Add localized guide copy and chapter metadata

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/zh-CN.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/en-US.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/content/index.js`

- [ ] **Step 1: Define chapter identifiers and open/close state**
- [ ] **Step 2: Add localized labels for drawer title, chapter tabs, section headings, summaries, commands, examples, and warnings**
- [ ] **Step 3: Build small helper methods that return PCI and USB guide section data from i18n keys**

### Task 2: Render the shared drawer and wire card actions

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/content/index.js`

- [ ] **Step 1: Add `View Configuration Guide` actions to the PCI and USB card headers**
- [ ] **Step 2: Open the same drawer with the corresponding active chapter**
- [ ] **Step 3: Render chapter switching, structured content blocks, code examples, and field mapping inside the drawer**
- [ ] **Step 4: Confirm the existing save and edit logic is untouched**

## Chunk 2: Presentation and Verification

### Task 3: Style the guide surface for desktop and mobile

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/content/index.less`

- [ ] **Step 1: Add styles for header actions, drawer summary, chapter switch, section cards, example blocks, and notes**
- [ ] **Step 2: Add responsive rules so the drawer remains readable on narrower screens**

### Task 4: Verify the page still builds cleanly

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/content/index.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/content/index.less`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/zh-CN.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/en-US.json`

- [ ] **Step 1: Run `yarn build` in `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui`**
- [ ] **Step 2: Review the diff to ensure only documentation UI, localization, and styling changed**
