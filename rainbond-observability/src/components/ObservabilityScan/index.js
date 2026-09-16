import React, { Component } from 'react'
import * as echarts from 'echarts';

export default class ObservabilityScan extends Component {
    constructor(props) {
        super(props)
    }

    componentDidMount() {
        this.loadObservabilityScan()
    }
    loadObservabilityScan = () => {
        const { keys, ok, abnormal, warning, formatMessage } = this.props
        const echartsId = '#' + 'Scan' + keys
        // 1.创建实例对象
        const myEcharts1 = echarts.init(document.querySelector(echartsId));
        // 2. options配置项
        const dataList = [
            {  name: formatMessage({id:'monitarEnterprise.btn.status.health'}), labelLine: { show: ok == 0 ? false : true }, label: { show: ok == 0 ? false : true } },
            {  name: formatMessage({id:'monitarEnterprise.btn.status.warning'}), labelLine: { show: warning == 0 ? false : true }, label: { show: warning == 0 ? false : true } },
            {  name: formatMessage({id:'monitarEnterprise.btn.status.error'}), labelLine: { show: abnormal == 0 ? false : true }, label: { show: abnormal == 0 ? false : true } },
          ];
          dataList[0].value = ok
          dataList[1].value = warning
          dataList[2].value = abnormal

        const option = {
            title: [{
              textStyle: {
                color: "#000",
                fontSize: 14,
              }
            }],
            legend: {
              top: "88%",  //通过这个数值调整图例的堆叠
              orient: 'vertical',
              left:'36%',
              textStyle: {
                color: '#000',
                fontSize: 12,
              },

            },
            backgroundColor: '#fff',////开发的时候注释掉
            tooltip: {
              trigger: 'item',
            },
            series: [
              {
                type: 'pie',
                color: ['#2CC66A', '#fadb14', '#f5222d'],
                radius: '70%',
                left: '20%',
                data: dataList,
                label: {
                  normal: {
                          show: true,
                          position: 'inside',
                          formatter: '{value|{c}%}',
                          // function(e){
                          //   console.log(e,'e')
                          //   let data = e.data
                          //   if(data.value == 0){
                          //     data.labelLine.show = false
                          //     data.label = false
                          //     data.name = ''
                          //     e.name = ''
                          //   }else{
                          //     return `${data.value}%`
                          //   }
                          // }
                          rich: {
                              value: {
                                  fontSize: 16,
                                  color:'#ffffff',
                              },
                          },
                      }
                },
              },
            ],
          };
        // 3. 配置项和数据给实例化对象
        myEcharts1.setOption(option);
        // 4. 当我们浏览器缩放的时候，图表也等比例缩放
        window.addEventListener('resize', function () {
            // 让我们的图表调用 resize这个方法
            myEcharts1.resize();
        });
    };
    render() {
        const { keys } = this.props
        return (
            <div id={'Scan' + keys} key={keys} style={{ width: '100%', height: '190px' }} />
        )
    }
}