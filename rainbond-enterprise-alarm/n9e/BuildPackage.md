## 打包说明
1. 本项目首先前端通过 npm run build 打包生成静态文件目录 pub
2. 该 pub 目录放置于根目录下
3. 执行 make all 打包生成最终的镜像，并进行推送

## 使用说明
IAM_GW_HOST: IAM内部网关地址
SMS_TEMPLATE_ID: 短信模板ID
