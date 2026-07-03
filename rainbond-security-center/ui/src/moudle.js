import PlatformSecurityCenter from './modules/root'
import ComponentSecurityReport from './modules/other'
import { RainbondRootPagePlugin } from 'xu-demo-data'

export const plugin = new RainbondRootPagePlugin()
  .setRootPage(PlatformSecurityCenter)
  .addOtherPage(ComponentSecurityReport)

plugin.viewPages = {
  Platform: PlatformSecurityCenter,
  Component: ComponentSecurityReport
}
