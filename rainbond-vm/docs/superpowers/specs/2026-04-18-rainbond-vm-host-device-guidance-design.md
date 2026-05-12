# Rainbond VM Host Device Guidance Design

## 1. Background

`rainbond-vm` already exposes editable KubeVirt host device fields for:

- `pciHostDevices`
- `usb`

These fields are powerful but not self-explanatory for platform administrators. The current page only provides short placeholders, while the real setup workflow depends on host BIOS settings, kernel parameters, driver binding, KubeVirt feature gates, and device ID discovery.

Without embedded guidance, administrators must leave the page to search KubeVirt documentation, translate field semantics back to the UI, and manually piece together the required cluster preparation steps.

## 2. Goals

- Add embedded administrator guidance for PCI and USB host device configuration.
- Explain how to prepare the host and cluster before saving KubeVirt configuration.
- Explain how each page field maps to KubeVirt concepts and where the values come from.
- Keep the main form compact and focused on editing.

## 3. Non-Goals

- No backend API changes.
- No dynamic documentation fetched from KubeVirt or the cluster.
- No full VMI creation wizard or workload onboarding flow.
- No vendor-specific vGPU instructions beyond a short mediated-device note.

## 4. User Journey

1. A platform administrator opens the VM settings page.
2. They reach the PCI or USB configuration card and are unsure how to prepare the node or fill the fields.
3. They click `View Configuration Guide`.
4. A shared right-side drawer opens and lands on the matching chapter (`PCI` or `USB`).
5. The administrator reads:
   - what the feature is for
   - required host or cluster preparation
   - how to discover the correct IDs
   - a minimal KubeVirt CR example
   - important operational caveats
6. They close the drawer and continue editing the form without losing page context.

## 5. UX Design

### 5.1 Chosen Interaction

Use a shared `Drawer` for long-form documentation.

Why this approach:

- long operational content fits naturally in a side panel
- the main page remains clean and task-focused
- PCI and USB can share one component and one visual pattern
- the drawer can switch chapters without forcing the user to reopen it

### 5.2 Entry Points

- Add a guide action in the PCI card header
- Add a guide action in the USB card header

Both actions open the same drawer but select different active sections.

### 5.3 Drawer Structure

Top area:

- title
- short summary explaining that the content is for platform administrators
- chapter switch for `PCI` and `USB`

Body:

- section cards for preparation steps
- compact command examples
- minimal YAML examples
- field-to-meaning mapping
- warnings and caveats

## 6. Content Design

### 6.1 PCI Chapter

The PCI chapter summarizes KubeVirt guidance into these blocks:

1. What this feature is
   - PCI passthrough supports GPUs, NVMe, QAT, NICs, and other PCI or PCIe devices
   - it is not GPU-only
2. Host prerequisites
   - enable virtualization and IOMMU in BIOS
   - enable `intel_iommu=on` or `amd_iommu=on`
   - load `vfio-pci`
   - rebind the target device from the original driver to `vfio-pci`
3. How to find parameters
   - use `lspci -nn` to find `vendor_id:product_id`
   - map that value to `pciVendorSelector`
   - explain `resourceName` as the cluster-visible resource identifier referenced later by VMI specs
4. KubeVirt CR example
   - show `configuration.permittedHostDevices.pciHostDevices`
5. Important reminders
   - `externalResourceProvider` means allocation is handled by an external device plugin
   - same-model NVMe devices may be assigned unpredictably, so node placement may still matter

### 6.2 USB Chapter

The USB chapter summarizes KubeVirt guidance into these blocks:

1. What this feature is
   - USB host passthrough is available in newer KubeVirt versions and must be explicitly exposed by admins
2. Cluster prerequisites
   - editing KubeVirt CR requires admin privileges
   - `HostDevices` feature gate must be enabled
3. How to find parameters
   - `selectors.vendor` and `selectors.product` are the USB device IDs
   - `resourceName` is the name exposed to the cluster and referenced by VM specs
4. KubeVirt CR examples
   - single USB device example
   - grouped peripherals example using multiple selectors under one resource
5. Important reminders
   - grouped USB devices must all be present for the workload expectation to match the declared resource

### 6.3 Field Mapping

Add an explicit field mapping section so administrators can move between the form and the guide without ambiguity:

- `pciVendorSelector` = `vendor_id:product_id`
- `resourceName` = resource exposed by KubeVirt for later VM usage
- `usb[].resourceName` = grouped USB resource name
- `usb[].selectors[].vendor` = USB vendor ID
- `usb[].selectors[].product` = USB product ID

## 7. Implementation Scope

Frontend-only changes under `rainbond-vm/ui`:

- `src/pages/content/index.js`
- `src/pages/content/index.less`
- `src/locales/zh-CN.json`
- `src/locales/en-US.json`

No data payload or request helper changes are required.

## 8. Testing Strategy

- Run `yarn build` in `rainbond-vm/ui`
- Verify the drawer opens from both PCI and USB sections
- Verify the active chapter matches the entry point
- Verify save behavior and form state remain unchanged

## 9. Risks and Mitigations

- Risk: Long guidance overwhelms the page
  - Mitigation: keep it in a drawer and structure it into short blocks
- Risk: Content drifts from page field semantics
  - Mitigation: include an explicit field mapping section
- Risk: Localization becomes inconsistent
  - Mitigation: add the drawer copy to both `zh-CN` and `en-US`
