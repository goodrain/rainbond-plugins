/**
 * 运行时动态拼接 public 目录下静态资源的完整路径
 * 用于在子路径部署（iframe 嵌入）场景下，正确引用 public/ 目录中的图片、字体等静态资源
 */

// 从地址栏获取 regionName 参数
const getRegionID = (): string => {
    const pathnameMatch = window.location.pathname.match(/\/console\/regions\/([^/]+)\/backend\/plugins\//);
    if (pathnameMatch && pathnameMatch[1]) {
        return pathnameMatch[1];
    }
    const hash = window.location.hash;
    const searchParams = new URLSearchParams(hash.split('?')[1] || '');
    return searchParams.get('regionName') || '';
};

/**
 * 为 public 目录下的静态资源路径拼接代理前缀
 * 例如: withBasePath('/image/logo.png') => '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm/image/logo.png'
 * 
 * 当不在 iframe 嵌入场景下（直接访问 n9e-fe）时，返回原始路径
 */
export function withBasePath(path: string): string {
    // 判断是否在 iframe 嵌入场景下
    // 如果当前页面是顶层窗口（不在 iframe 中），直接返回原始路径
    try {
        if (window.self === window.top) {
            return path;
        }
    } catch (e) {
        // 跨域 iframe 中访问 window.top 会抛异常，说明在 iframe 中
    }

    const pluginName = 'rainbond-enterprise-alarm';
    const regionID = getRegionID();
    const base = `/console/regions/${regionID}/backend/plugins/${pluginName}`;
    return `${base}${path}`;
}
