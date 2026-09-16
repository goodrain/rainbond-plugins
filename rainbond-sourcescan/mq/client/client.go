package client

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"rainbond-sourcescan/mq/api/grpc/pb"

	"google.golang.org/grpc"
	"google.golang.org/grpc/keepalive"
)

// MQClient mq client interface
type MQClient interface {
	pb.TaskQueueClient
	Close()
	SendTask(topic string, taskType string, taskBody interface{}, arch string) error
}

type mqClient struct {
	pb.TaskQueueClient
	ctx    context.Context
	cancel context.CancelFunc
}

// NewMqClient creates a new mq client
func NewMqClient(mqAddr string) (MQClient, error) {
	ctx, cancel := context.WithCancel(context.Background())

	// Configure keepalive parameters
	kaParams := keepalive.ClientParameters{
		Time:                10 * time.Second,
		Timeout:             3 * time.Second,
		PermitWithoutStream: true,
	}

	conn, err := grpc.DialContext(ctx, mqAddr,
		grpc.WithInsecure(),
		grpc.WithKeepaliveParams(kaParams),
	)
	if err != nil {
		cancel()
		return nil, err
	}

	cli := pb.NewTaskQueueClient(conn)
	client := &mqClient{
		ctx:             ctx,
		cancel:          cancel,
		TaskQueueClient: cli,
	}
	return client, nil
}

// Close closes the mq grpc client
func (m *mqClient) Close() {
	m.cancel()
}

// SendTask sends a task to the specified topic
func (m *mqClient) SendTask(topic string, taskType string, taskBody interface{}, arch string) error {
	taskJSON, err := json.Marshal(taskBody)
	if err != nil {
		return fmt.Errorf("failed to marshal task body: %w", err)
	}

	request := &pb.EnqueueRequest{
		Topic: topic,
		Message: &pb.TaskMessage{
			TaskType:   taskType,
			CreateTime: time.Now().Format(time.RFC3339),
			TaskBody:   taskJSON,
			User:       "source-scan",
			Arch:       arch,
		},
	}

	ctx, cancel := context.WithTimeout(m.ctx, time.Second*5)
	defer cancel()

	_, err = m.TaskQueueClient.Enqueue(ctx, request)
	if err != nil {
		return fmt.Errorf("failed to enqueue task: %w", err)
	}

	return nil
}
