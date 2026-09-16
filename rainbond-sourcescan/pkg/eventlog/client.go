package eventlog

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"rainbond-sourcescan/api/eventlog/grpc/pb"

	"github.com/sirupsen/logrus"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

// Client EventLog 客户端
type Client struct {
	ctx          context.Context
	cancel       context.CancelFunc
	serverAddr   string
	eventID      string

	// gRPC 连接
	grpcConn     *grpc.ClientConn
	grpcClient   pb.EventLogClient
	stream       pb.EventLog_LogClient

	// 缓冲 channel（异步发送）
	sendChan chan *EventMessage

	// 重连控制
	mu           sync.RWMutex
	connected    bool
	reconnecting bool

	// 配置
	bufferSize     int
	reconnectDelay time.Duration
}

// EventMessage 事件日志消息
type EventMessage struct {
	EventID string `json:"event_id"`
	Step    string `json:"step"`
	Status  string `json:"status,omitempty"`
	Message string `json:"message"`
	Level   string `json:"level"`
	Time    string `json:"time"`
}

// Config 客户端配置
type Config struct {
	ServerAddr     string        // EventLog 服务地址
	EventID        string        // 事件 ID
	BufferSize     int           // 缓冲 channel 大小
	ReconnectDelay time.Duration // 重连延迟
}

// NewClient 创建 EventLog 客户端
func NewClient(cfg Config) (*Client, error) {
	if cfg.ServerAddr == "" {
		return nil, fmt.Errorf("serverAddr is required")
	}
	if cfg.EventID == "" {
		return nil, fmt.Errorf("eventID is required")
	}

	ctx, cancel := context.WithCancel(context.Background())

	if cfg.BufferSize == 0 {
		cfg.BufferSize = 1000
	}
	if cfg.ReconnectDelay == 0 {
		cfg.ReconnectDelay = 5 * time.Second
	}

	c := &Client{
		ctx:            ctx,
		cancel:         cancel,
		serverAddr:     cfg.ServerAddr,
		eventID:        cfg.EventID,
		sendChan:       make(chan *EventMessage, cfg.BufferSize),
		bufferSize:     cfg.BufferSize,
		reconnectDelay: cfg.ReconnectDelay,
	}

	// 启动发送 goroutine
	go c.sendLoop()

	return c, nil
}

// sendLoop 发送循环（处理重连）
func (c *Client) sendLoop() {
	for {
		select {
		case <-c.ctx.Done():
			return
		default:
			if err := c.connect(); err != nil {
				logrus.Errorf("[EventLog] Failed to connect to EventLog server %s: %v, retrying in %v...", c.serverAddr, err, c.reconnectDelay)
				time.Sleep(c.reconnectDelay)
				continue
			}

			// 开始发送消息
			c.handleMessages()
		}
	}
}

// connect 建立 gRPC 连接
func (c *Client) connect() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
	defer cancel()

	// 建立 gRPC 连接
	conn, err := grpc.DialContext(ctx, c.serverAddr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithBlock(),
	)
	if err != nil {
		return fmt.Errorf("failed to dial: %w", err)
	}

	// 创建 gRPC 客户端
	grpcClient := pb.NewEventLogClient(conn)

	// 创建流式连接
	stream, err := grpcClient.Log(c.ctx)
	if err != nil {
		conn.Close()
		return fmt.Errorf("failed to create stream: %w", err)
	}

	c.grpcConn = conn
	c.grpcClient = grpcClient
	c.stream = stream
	c.connected = true

	logrus.Infof("[EventLog] Connected to EventLog server: %s for event: %s", c.serverAddr, c.eventID)
	return nil
}

// handleMessages 处理消息发送
func (c *Client) handleMessages() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case msg := <-c.sendChan:
			if err := c.send(msg); err != nil {
				logrus.Errorf("[EventLog] Failed to send log: %v, reconnecting...", err)
				c.markDisconnected()
				return // 退出，重新连接
			}
		}
	}
}

// send 发送单条消息
func (c *Client) send(msg *EventMessage) error {
	c.mu.RLock()
	stream := c.stream
	c.mu.RUnlock()

	if stream == nil {
		return fmt.Errorf("stream not initialized")
	}

	// 序列化为 JSON
	data, err := json.Marshal(msg)
	if err != nil {
		return fmt.Errorf("failed to marshal message: %w", err)
	}

	// 发送到 gRPC stream
	if err := stream.Send(&pb.LogMessage{Log: data}); err != nil {
		return fmt.Errorf("failed to send message: %w", err)
	}

	return nil
}

// markDisconnected 标记为断开连接
func (c *Client) markDisconnected() {
	c.mu.Lock()
	defer c.mu.Unlock()

	c.connected = false

	if c.stream != nil {
		c.stream.CloseSend()
		c.stream = nil
	}

	if c.grpcConn != nil {
		c.grpcConn.Close()
		c.grpcConn = nil
	}

	c.grpcClient = nil
}

// Info 发送 info 级别日志
func (c *Client) Info(step, message string) {
	c.sendMessage(step, message, "info", "")
}

// InfoWithStatus 发送带状态的 info 日志
func (c *Client) InfoWithStatus(step, message, status string) {
	c.sendMessage(step, message, "info", status)
}

// Error 发送 error 级别日志
func (c *Client) Error(step, message string) {
	c.sendMessage(step, message, "error", "failure")
}

// ErrorWithStatus 发送带状态的 error 日志
func (c *Client) ErrorWithStatus(step, message, status string) {
	c.sendMessage(step, message, "error", status)
}

// Debug 发送 debug 级别日志
func (c *Client) Debug(step, message string) {
	c.sendMessage(step, message, "debug", "")
}

// SendWithStatus 发送带自定义状态和级别的日志
func (c *Client) SendWithStatus(step, message, level, status string) {
	c.sendMessage(step, message, level, status)
}

// sendMessage 内部发送方法
func (c *Client) sendMessage(step, message, level, status string) {
	msg := &EventMessage{
		EventID: c.eventID,
		Step:    step,
		Status:  status,
		Message: message,
		Level:   level,
		Time:    time.Now().Format(time.RFC3339),
	}

	// 非阻塞发送
	select {
	case c.sendChan <- msg:
		// 成功发送到 channel
	default:
		// channel 满了，丢弃消息
		logrus.Warnf("[EventLog] Send channel full (size: %d), dropping message: %s", c.bufferSize, message)
	}
}

// Close 关闭客户端
func (c *Client) Close() error {
	c.cancel()

	c.mu.Lock()
	defer c.mu.Unlock()

	if c.stream != nil {
		c.stream.CloseSend()
	}

	if c.grpcConn != nil {
		c.grpcConn.Close()
	}

	logrus.Infof("[EventLog] EventLog client closed for event: %s", c.eventID)
	return nil
}

// IsConnected 检查连接状态
func (c *Client) IsConnected() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.connected
}
