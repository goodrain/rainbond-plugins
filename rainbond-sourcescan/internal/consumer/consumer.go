package consumer

import (
	"context"
	"encoding/json"
	"os"
	"time"

	"rainbond-sourcescan/internal/config"
	"rainbond-sourcescan/internal/executor"
	"rainbond-sourcescan/mq/api/grpc/pb"
	"rainbond-sourcescan/mq/client"

	"github.com/sirupsen/logrus"
	"google.golang.org/grpc"
)

// TaskManager manages the consumption of source scan tasks
type TaskManager struct {
	ctx        context.Context
	cancel     context.CancelFunc
	client     client.MQClient
	executor   *executor.Executor
	config     *config.Config
	ready      bool
}

// NewTaskManager creates a new task manager
func NewTaskManager(cfg *config.Config, exec *executor.Executor) (*TaskManager, error) {
	ctx, cancel := context.WithCancel(context.Background())

	mqClient, err := client.NewMqClient(cfg.MQ.Address)
	if err != nil {
		cancel()
		return nil, err
	}

	return &TaskManager{
		ctx:      ctx,
		cancel:   cancel,
		client:   mqClient,
		executor: exec,
		config:   cfg,
		ready:    false,
	}, nil
}

// Start starts the task manager
func (t *TaskManager) Start(errChan chan error) error {
	logrus.Info("Starting task consumer...")
	go t.Do(errChan)

	// Wait for consumer loop to start
	logrus.Info("Waiting for consumer loop to start...")
	time.Sleep(time.Second * 3)

	// Send a warmup task
	ctx, cancel := context.WithTimeout(context.Background(), time.Second*5)
	defer cancel()

	testBody := map[string]string{"test": "warmup"}
	testJSON, _ := json.Marshal(testBody)

	_, err := t.client.Enqueue(ctx, &pb.EnqueueRequest{
		Topic: t.config.MQ.Topic,
		Message: &pb.TaskMessage{
			TaskType:   "warmup",
			CreateTime: time.Now().Format(time.RFC3339),
			TaskBody:   testJSON,
			User:       "system",
		},
	})

	if err != nil {
		logrus.Warnf("Warmup enqueue failed (non-critical): %v", err)
	} else {
		logrus.Info("Warmup task sent, consumer loop should be active now")
		time.Sleep(time.Millisecond * 500)
	}

	t.ready = true
	logrus.Info("Task consumer started successfully")
	return nil
}

// Do runs the main consumer loop
func (t *TaskManager) Do(errChan chan error) {
	hostName, _ := os.Hostname()
	clientHost := hostName + "-source-scan"

	for {
		select {
		case <-t.ctx.Done():
			logrus.Info("Consumer loop stopped")
			return
		default:
			ctx, cancel := context.WithCancel(t.ctx)
			data, err := t.client.Dequeue(ctx, &pb.DequeueRequest{
				Topic:      t.config.MQ.Topic,
				ClientHost: clientHost,
			})
			cancel()

			if err != nil {
				if grpc.ErrorDesc(err) == context.DeadlineExceeded.Error() {
					logrus.Debug("Dequeue timeout, retrying...")
					continue
				}
				if grpc.ErrorDesc(err) == "context timeout" {
					logrus.Debug("Context timeout, retrying...")
					continue
				}
				logrus.Errorf("Message dequeue failure: %v, will retry", err)
				time.Sleep(time.Second * 2)
				continue
			}

			// Handle warmup tasks
			if data.TaskType == "warmup" {
				logrus.Debug("Received warmup task, ignoring")
				continue
			}

			// Validate task
			if data.TaskType == "" || data.TaskId == "" {
				logrus.Warnf("Received invalid task with empty type or id, ignoring")
				continue
			}

			logrus.Infof("Received task: type=%s, id=%s", data.TaskType, data.TaskId)

			// Process the task
			if err := t.executor.HandleTask(data); err != nil {
				logrus.Errorf("Failed to handle task %s: %v", data.TaskId, err)
				// TODO: Send task back to builder topic on error
			}
		}
	}
}

// Stop stops the task manager
func (t *TaskManager) Stop() error {
	logrus.Info("Stopping task consumer...")
	t.cancel()

	if t.client != nil {
		t.client.Close()
	}

	logrus.Info("Task consumer stopped")
	return nil
}

// IsReady returns whether the task manager is ready
func (t *TaskManager) IsReady() bool {
	return t.ready
}
