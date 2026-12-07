import AppBackUpPage from './moudle/appBackUpPage'
import CustomizationPage from './moudle/customizationPage'
import PackageUploadPage from './moudle/packageUploadPage'
import PermissionPage from './moudle/permissionPage'
import OverMarkPage from './moudle/overMarkPage'
import EntryLogPage from './moudle/entryLogPage'
import OperationLogPage from './moudle/operationLogPage'
import DiskCleanupPage from './moudle/diskCleanupPage'
import {  RainbondEnterprisePagePlugin } from 'xu-demo-data'

export  const plugin = new RainbondEnterprisePagePlugin().setAppBackUpPage(AppBackUpPage).setCustomizationPagee(CustomizationPage).setPackageUploadPage(PackageUploadPage).setPermissionPage(PermissionPage).setOtherPage('OverMarkPage', OverMarkPage).setOtherPage('EntryLogPage',EntryLogPage).setOtherPage('OperationLogPage',OperationLogPage)
plugin.setOtherPage('DiskCleanupPage', DiskCleanupPage)
// The installation-owned rainbond-disk alias uses this same AMD bundle.
plugin.setOtherPage('root', DiskCleanupPage)
plugin.viewPages = { Platform: DiskCleanupPage }

// import EntryLogPage from './moudle/entryLogPage'
// import OperationLogPage from './moudle/operationLogPage'
// .setEntryLogPage(EntryLogPage).setOperationLogPage(OperationLogPage)
