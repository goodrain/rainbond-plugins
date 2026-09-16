import { AppLayout } from '@/components/layout/AppLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Server, Users, Box, FileText, Cloud, Cpu, HardDrive, Settings } from 'lucide-react';

export default function Index() {
  return (
    <AppLayout>
      <div className="p-6 space-y-6">
        {/* Platform Info */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              <CardTitle className="text-lg">平台信息</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex justify-between">
                <div className="space-y-3">
                  <div className="flex items-center gap-4">
                    <span className="text-muted-foreground w-24">企业名称:</span>
                    <span className="text-primary font-medium">平台信息</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-muted-foreground w-24">联合云ID:</span>
                    <span className="font-mono text-sm">dec7aa888bd0406d9d828da34de02904</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-muted-foreground w-24">平台版本:</span>
                    <span>011308-e35e84c-2026-01-13-09</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-muted-foreground w-24">创建时间:</span>
                    <span>2026-01-12 07:40:54</span>
                  </div>
                </div>
                <div className="flex flex-col items-center">
                  <div className="w-20 h-20 relative">
                    <Cloud className="w-20 h-20 text-green-500" />
                  </div>
                  <span className="text-sm text-muted-foreground mt-2">有新版本！</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center gap-2">
              <Box className="h-5 w-5 text-primary" />
              <CardTitle className="text-lg">数据总览</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-4">
                <div className="text-center">
                  <div className="text-3xl font-bold text-primary">1</div>
                  <div className="text-sm text-muted-foreground">集群</div>
                </div>
                <div className="text-center">
                  <div className="text-3xl font-bold text-primary">8</div>
                  <div className="text-sm text-muted-foreground">团队</div>
                </div>
                <div className="text-center">
                  <div className="text-3xl font-bold text-primary">1</div>
                  <div className="text-sm text-muted-foreground">用户</div>
                </div>
                <div className="text-center">
                  <div className="text-3xl font-bold text-primary">0</div>
                  <div className="text-sm text-muted-foreground">应用模板</div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Enterprise Info */}
        <Card>
          <CardHeader className="flex flex-row items-center gap-2">
            <Settings className="h-5 w-5 text-primary" />
            <CardTitle className="text-lg">企业版授权信息</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="flex items-center gap-4">
                <span className="text-muted-foreground w-20">授权码:</span>
                <span className="font-mono text-sm text-muted-foreground truncate max-w-2xl">
                  f-WNYtrUGPPA4pYasaFB9RVBr09SGsFRNsbcUBTY1sPQSf4sT_vQDvJnIqOenR8GGX_Bmim3MCrqZRIAGQozqIN...
                </span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                <div>
                  <span className="text-muted-foreground">授权时间:</span>
                  <span className="ml-2">不限制</span>
                </div>
                <div>
                  <span className="text-muted-foreground">授权企业:</span>
                  <span className="ml-2">rainbond</span>
                </div>
                <div>
                  <span className="text-muted-foreground">联系方式:</span>
                  <span className="ml-2">029-12345678</span>
                </div>
                <div>
                  <span className="text-muted-foreground">集群授权:</span>
                  <span className="ml-2">不限制</span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Cluster Info */}
        <Card>
          <CardHeader className="flex flex-row items-center gap-2">
            <Server className="h-5 w-5 text-primary" />
            <CardTitle className="text-lg">集群信息</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <span className="font-medium">默认集群</span>
                <Badge variant="outline" className="bg-green-100 text-green-800 border-green-200">
                  <span className="w-2 h-2 bg-green-500 rounded-full mr-1.5"></span>
                  运行中
                </Badge>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-6">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center">
                  <div className="text-blue-600 text-2xl">⎈</div>
                </div>
                <div className="text-sm space-y-1">
                  <div className="text-muted-foreground">集群版本: -</div>
                  <div className="text-muted-foreground">Kubernetes版本: 1.30.4-vke.7</div>
                  <div className="text-muted-foreground">创建时间: 2025-06-08</div>
                </div>
              </div>

              <div className="text-center">
                <div className="text-sm text-muted-foreground mb-2">
                  CPU总量:<span className="text-foreground font-medium ml-1">4 Core</span>
                </div>
                <div className="relative w-24 h-24 mx-auto">
                  <svg className="w-24 h-24 transform -rotate-90">
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      stroke="currentColor"
                      strokeWidth="8"
                      fill="none"
                      className="text-muted"
                    />
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      stroke="currentColor"
                      strokeWidth="8"
                      fill="none"
                      strokeDasharray={`${48.75 * 2.51} ${100 * 2.51}`}
                      className="text-primary"
                    />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="text-lg font-semibold">48.75%</span>
                  </div>
                </div>
                <div className="text-sm text-muted-foreground mt-2">
                  已分配 <span className="text-foreground">1.95Core</span>
                </div>
              </div>

              <div className="text-center">
                <div className="text-sm text-muted-foreground mb-2">
                  内存总量:<span className="text-foreground font-medium ml-1">12.76 GB</span>
                </div>
                <div className="relative w-24 h-24 mx-auto">
                  <svg className="w-24 h-24 transform -rotate-90">
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      stroke="currentColor"
                      strokeWidth="8"
                      fill="none"
                      className="text-muted"
                    />
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      stroke="currentColor"
                      strokeWidth="8"
                      fill="none"
                      strokeDasharray={`${19.59 * 2.51} ${100 * 2.51}`}
                      className="text-green-500"
                    />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="text-lg font-semibold">19.59%</span>
                  </div>
                </div>
                <div className="text-sm text-muted-foreground mt-2">
                  已分配 <span className="text-foreground">2.5GB</span>
                </div>
              </div>

              <div className="text-center">
                <div className="text-sm text-muted-foreground mb-2">正常/节点总数</div>
                <div className="text-4xl font-bold">
                  <span className="text-primary">1</span>
                  <span className="text-muted-foreground">/1</span>
                </div>
              </div>

              <div className="text-center">
                <div className="text-sm text-muted-foreground mb-2">运行组件数 (Pod)</div>
                <div className="text-4xl font-bold text-primary">16</div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
