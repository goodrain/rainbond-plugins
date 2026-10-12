package repository

import (
	"context"
	"crypto/tls"
	"errors"
	"time"

	redis "github.com/redis/go-redis/v9"
)

const (
	defaultRedisPoolSize     = 32
	defaultRedisMinIdleConns = 4
)

// RedisClient keeps the repository's generic command contract while delegating
// connection reuse and pipelining to go-redis. Transparent command retries are
// disabled because the collector uses non-idempotent counters and Lua writes.
type RedisClient struct {
	client *redis.Client
}

type RedisClientConfig struct {
	Addr         string
	Password     string
	DB           int
	Timeout      time.Duration
	TLS          bool
	PoolSize     int
	MinIdleConns int
}

func NewRedisClient(cfg RedisClientConfig) *RedisClient {
	if cfg.Addr == "" {
		cfg.Addr = "127.0.0.1:6379"
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 3 * time.Second
	}
	if cfg.PoolSize <= 0 {
		cfg.PoolSize = defaultRedisPoolSize
	}
	if cfg.MinIdleConns < 0 {
		cfg.MinIdleConns = 0
	}
	if cfg.MinIdleConns == 0 {
		cfg.MinIdleConns = defaultRedisMinIdleConns
	}
	if cfg.MinIdleConns > cfg.PoolSize {
		cfg.MinIdleConns = cfg.PoolSize
	}

	options := &redis.Options{
		Addr:            cfg.Addr,
		Password:        cfg.Password,
		DB:              cfg.DB,
		Protocol:        2,
		MaxRetries:      -1,
		DialTimeout:     cfg.Timeout,
		ReadTimeout:     cfg.Timeout,
		WriteTimeout:    cfg.Timeout,
		PoolTimeout:     cfg.Timeout,
		PoolSize:        cfg.PoolSize,
		MaxActiveConns:  cfg.PoolSize,
		MinIdleConns:    cfg.MinIdleConns,
		DisableIdentity: true,
	}
	if cfg.TLS {
		options.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return &RedisClient{client: redis.NewClient(options)}
}

func (c *RedisClient) Do(ctx context.Context, args ...string) (interface{}, error) {
	if len(args) == 0 {
		return nil, errors.New("redis command is empty")
	}
	value, err := c.client.Do(ctx, stringArgsToInterfaces(args)...).Result()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return normalizeRedisValue(value), nil
}

func (c *RedisClient) DoBatch(ctx context.Context, commands ...[]string) ([]interface{}, error) {
	if len(commands) == 0 {
		return []interface{}{}, nil
	}
	pipe := c.client.Pipeline()
	results := make([]*redis.Cmd, 0, len(commands))
	for _, command := range commands {
		if len(command) == 0 {
			return nil, errors.New("redis command is empty")
		}
		results = append(results, pipe.Do(ctx, stringArgsToInterfaces(command)...))
	}
	_, execErr := pipe.Exec(ctx)

	values := make([]interface{}, 0, len(results))
	for _, result := range results {
		value, err := result.Result()
		if errors.Is(err, redis.Nil) {
			values = append(values, nil)
			continue
		}
		if err != nil {
			return nil, err
		}
		values = append(values, normalizeRedisValue(value))
	}
	if execErr != nil && !errors.Is(execErr, redis.Nil) {
		return nil, execErr
	}
	return values, nil
}

func (c *RedisClient) Close() error {
	if c == nil || c.client == nil {
		return nil
	}
	return c.client.Close()
}

func stringArgsToInterfaces(args []string) []interface{} {
	values := make([]interface{}, len(args))
	for index, value := range args {
		values[index] = value
	}
	return values
}

func normalizeRedisValue(value interface{}) interface{} {
	switch typed := value.(type) {
	case []byte:
		return string(typed)
	case []interface{}:
		normalized := make([]interface{}, len(typed))
		for index, item := range typed {
			normalized[index] = normalizeRedisValue(item)
		}
		return normalized
	default:
		return value
	}
}
