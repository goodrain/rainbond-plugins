import React, { Component } from 'react'
import * as echarts from 'echarts';

export default class ObservabilitySankey extends Component {
    constructor(props){
        super(props)
        this.chartId = props.isFullScreen ? 'SankeyFullscreen' : 'Sankey'
        this.myEcharts = null
    }

    componentDidMount(){
        this.loadObservabilitySankey()
    }

    componentDidUpdate(prevProps) {
        // 如果数据、全屏状态或数据类型发生变化，重新渲染图表
        if (prevProps.value !== this.props.value ||
            prevProps.isFullScreen !== this.props.isFullScreen ||
            prevProps.dataType !== this.props.dataType) {
            if (this.myEcharts) {
                this.myEcharts.dispose()
            }
            setTimeout(() => {
                this.loadObservabilitySankey()
            }, 100)
        }
    }

    componentWillUnmount() {
        if (this.myEcharts) {
            this.myEcharts.dispose()
        }
        window.removeEventListener('resize', this.handleResize)
    }
    handleResize = () => {
        if (this.myEcharts) {
            this.myEcharts.resize()
        }
    }

    // 格式化数值和单位的辅助函数
    formatValueWithUnit = (value, dataType) => {
        if (dataType === 'component_memory_overview') {
            // 内存分析：MB 转 GB
            if (value >= 1024) {
                return `${(value / 1024).toFixed(2)}GB`;
            } else {
                return `${value.toFixed(2)}MB`;
            }
        } else {
            // 流量分析：保持原样
            return `${value}（次访问）`;
        }
    }

    loadObservabilitySankey = () => {
        const {value, isFullScreen, dataType} = this.props
        const echartsId = '#' + this.chartId
        const chartElement = document.querySelector(echartsId)

        if (!chartElement) {
            console.warn('Chart element not found:', echartsId)
            return
        }

        // 1.创建实例对象
        this.myEcharts = echarts.init(chartElement);
        // 2. options配置项
          const option = {
            backgroundColor: isFullScreen ? 'transparent' : 'transparent',
            tooltip: {
              trigger: "item",
              triggerOn: "mousemove",
              backgroundColor: isFullScreen ? 'rgba(255, 255, 255, 0.9)' : 'rgba(50, 50, 50, 0.9)',
              textStyle: {
                color: isFullScreen ? '#333' : '#fff'
              }
            },
            series: {
              type: "sankey",
              layout: "none",
              zlevel: 10,
              top: isFullScreen ? 40 : 20,
              left: isFullScreen ? 40 : 20,
              right: isFullScreen ? 80 : 50,
              bottom: isFullScreen ? 40 : 20,
              nodeGap: isFullScreen ? 16 : 12,
              nodeWidth: isFullScreen ? 25 : 20,
              minHeight: 10,
              layoutIterations: 36, // 自动优化列表，尽量减少线的交叉，为0就是按照数据排列
              data: value.nodes, // 节点
              links: value.links, // 节点之间的连线
              draggable: false,
              focusNodeAdjacency: "allEdges", // 鼠标划上时高亮的节点和连线，allEdges表示鼠标划到节点上点亮节点上的连线及连线对应的节点
              lineStyle: {
                opacity: isFullScreen ? 0.3 : 0.5,
                curveness: 0.5,
              },
              emphasis: {
                lineStyle: {
                  opacity: isFullScreen ? 0.6 : 0.8,
                }
              },
              tooltip: {
                formatter: (params) => {
                  const formattedValue = this.formatValueWithUnit(params.value, dataType);
                  if (params.data.source) {
                    return `${params.name}：${formattedValue}`;
                  } else {
                    return `${params.data.id}：${formattedValue}`;
                  }

                },
              },
              detail: {
                offsetCenter: ["0%", "40%"],
                fontFamily: "serif",
              },
              levels: [
                {
                  depth: 0,
                  itemStyle: {
                    color: isFullScreen ? "#6db99c" : "#59b197",
                    font_size: 14,
                  },
                  lineStyle: {
                    color: isFullScreen ? "#6db99c" : "#59b197",
                    opacity: isFullScreen ? 0.3 : 0.2,
                  },
                  nodeGap: 8,
                },
                {
                  depth: 1,
                  itemStyle: {
                    color: isFullScreen ? "#7aa3d1" : "#6190be",
                  },
                  label: {
                    fontSize: 12,
                    color: isFullScreen ? "#e8e8e8" : "#5a5959",
                  },
                  nodeGap: 14,
                  lineStyle: {
                    color: "source",
                    opacity: isFullScreen ? 0.3 : 0.2,
                  },
                },
                {
                  depth: 2,
                  itemStyle: {
                    color: isFullScreen ? "#9d82c7" : "#8a6cb1",
                  },
                  lineStyle: {
                    color: isFullScreen ? "#9d82c7" : "#8a6cb1",
                    opacity: isFullScreen ? 0.3 : 0.2,
                  },
                },
                {
                  depth: 3,
                  itemStyle: {
                    color: isFullScreen ? "#d49cc8" : "#c58cba",
                  },
                  label: {
                    fontSize: 12,
                    position: "left",
                    color: isFullScreen ? "#e8e8e8" : "#5a5959",
                  },
                  lineStyle: {
                    color: "source",
                    opacity: isFullScreen ? 0.3 : 0.2,
                  },
                },
              ],
              label: {
                normal: {
                  fontSize: 12,
                  color: isFullScreen ? "#e8e8e8" : "#5a5959",
                  top: 2,
                },
              },
              itemStyle: {
                normal: {},
                emphasis: {
                  borderColor: isFullScreen ? "rgba(255, 255, 255, 0.6)" : "#333",
                  borderWidth: 1,
                }
              },
            },
          };
        // 3. 配置项和数据给实例化对象
        this.myEcharts.setOption(option);

        // 4. 当我们浏览器缩放的时候，图表也等比例缩放
        window.addEventListener('resize', this.handleResize);

        // 5. 强制调用一次resize确保图表正确显示
        setTimeout(() => {
            if (this.myEcharts) {
                this.myEcharts.resize();
            }
        }, 100);
    };
  render() {
    const { isFullScreen } = this.props
    const containerStyle = {
        width: '100%',
        height: '100%',
        minHeight: isFullScreen ? '600px' : '300px',
        marginTop: isFullScreen ? '0px' : '14px'
    }

    return (
        <div id={this.chartId} style={containerStyle} />
    )
  }
}