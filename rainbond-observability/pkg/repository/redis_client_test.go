package repository

import (
	"bufio"
	"fmt"
	"net"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type testRESPServer struct {
	listener    net.Listener
	accepted    atomic.Int64
	rejectHello atomic.Bool
	wg          sync.WaitGroup
	conns       sync.Map
}

func newTestRESPServer(t *testing.T) *testRESPServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	server := &testRESPServer{listener: listener}
	server.wg.Add(1)
	go func() {
		defer server.wg.Done()
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			server.accepted.Add(1)
			server.conns.Store(conn, struct{}{})
			server.wg.Add(1)
			go func() {
				defer server.wg.Done()
				defer server.conns.Delete(conn)
				defer conn.Close()
				reader := bufio.NewReader(conn)
				writer := bufio.NewWriter(conn)
				for {
					command, err := readTestRESPCommand(reader)
					if err != nil {
						return
					}
					switch strings.ToUpper(command[0]) {
					case "HELLO":
						if server.rejectHello.Load() {
							_, _ = writer.WriteString("-ERR unknown command 'HELLO'\r\n")
						} else {
							_, _ = writer.WriteString("*14\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n7.2.0\r\n$5\r\nproto\r\n:2\r\n$2\r\nid\r\n:1\r\n$4\r\nmode\r\n$10\r\nstandalone\r\n$4\r\nrole\r\n$6\r\nmaster\r\n$7\r\nmodules\r\n*0\r\n")
						}
					case "GET":
						_, _ = writer.WriteString("$-1\r\n")
					case "MGET":
						_, _ = writer.WriteString(fmt.Sprintf("*%d\r\n", len(command)-1))
						for range command[1:] {
							_, _ = writer.WriteString("$-1\r\n")
						}
					case "HGETALL":
						_, _ = writer.WriteString("*4\r\n$11\r\nroute_group\r\n$9\r\n/api/ping\r\n$13\r\nrequest_count\r\n$1\r\n7\r\n")
					case "FAIL":
						_, _ = writer.WriteString("-ERR forced failure\r\n")
					default:
						_, _ = writer.WriteString("+OK\r\n")
					}
					if err := writer.Flush(); err != nil {
						return
					}
				}
			}()
		}
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		server.conns.Range(func(key, _ interface{}) bool {
			_ = key.(net.Conn).Close()
			return true
		})
		server.wg.Wait()
	})
	return server
}

func readTestRESPCommand(reader *bufio.Reader) ([]string, error) {
	header, err := reader.ReadString('\n')
	if err != nil {
		return nil, err
	}
	if len(header) < 3 || header[0] != '*' {
		return nil, fmt.Errorf("unexpected command header %q", header)
	}
	count, err := strconv.Atoi(strings.TrimSpace(header[1:]))
	if err != nil {
		return nil, err
	}
	command := make([]string, 0, count)
	for index := 0; index < count; index++ {
		lengthLine, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}
		length, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(lengthLine, "$")))
		if err != nil {
			return nil, err
		}
		payload := make([]byte, length+2)
		if _, err := reader.Read(payload); err != nil {
			return nil, err
		}
		command = append(command, string(payload[:length]))
	}
	return command, nil
}

func TestRedisClientReusesConnectionsAcrossCommands(t *testing.T) {
	server := newTestRESPServer(t)
	client := NewRedisClient(RedisClientConfig{
		Addr:         server.listener.Addr().String(),
		Timeout:      time.Second,
		PoolSize:     1,
		MinIdleConns: 1,
	})
	t.Cleanup(func() { _ = client.Close() })

	for index := 0; index < 2; index++ {
		if _, err := client.Do(t.Context(), "PING"); err != nil {
			t.Fatalf("PING %d: %v", index, err)
		}
	}
	if got := server.accepted.Load(); got != 1 {
		t.Fatalf("accepted connections = %d; want 1 reused connection", got)
	}
}

func TestRedisClientNormalizesMissingValues(t *testing.T) {
	server := newTestRESPServer(t)
	client := NewRedisClient(RedisClientConfig{
		Addr:         server.listener.Addr().String(),
		Timeout:      time.Second,
		PoolSize:     1,
		MinIdleConns: 1,
	})
	t.Cleanup(func() { _ = client.Close() })

	value, err := client.Do(t.Context(), "GET", "missing")
	if err != nil {
		t.Fatalf("GET missing: %v", err)
	}
	if value != nil {
		t.Fatalf("GET missing = %#v; want nil", value)
	}
	values, err := client.Do(t.Context(), "MGET", "missing-a", "missing-b")
	if err != nil {
		t.Fatalf("MGET missing: %v", err)
	}
	items, ok := values.([]interface{})
	if !ok || len(items) != 2 || items[0] != nil || items[1] != nil {
		t.Fatalf("MGET missing = %#v; want []interface{}{nil, nil}", values)
	}
}

func TestRedisClientSupportsRedisFiveWithoutHELLO(t *testing.T) {
	server := newTestRESPServer(t)
	server.rejectHello.Store(true)
	client := NewRedisClient(RedisClientConfig{
		Addr:         server.listener.Addr().String(),
		Timeout:      time.Second,
		PoolSize:     1,
		MinIdleConns: 1,
	})
	t.Cleanup(func() { _ = client.Close() })

	value, err := client.Do(t.Context(), "PING")
	if err != nil {
		t.Fatalf("PING against Redis 5 compatible server: %v", err)
	}
	if value != "OK" {
		t.Fatalf("PING = %#v; want OK", value)
	}
}

func TestRedisClientPreservesHashArrayResponses(t *testing.T) {
	server := newTestRESPServer(t)
	client := NewRedisClient(RedisClientConfig{
		Addr:         server.listener.Addr().String(),
		Timeout:      time.Second,
		PoolSize:     1,
		MinIdleConns: 1,
	})
	t.Cleanup(func() { _ = client.Close() })

	values, err := client.DoBatch(t.Context(), []string{"HGETALL", "bucket-a"})
	if err != nil {
		t.Fatalf("HGETALL batch: %v", err)
	}
	if len(values) != 1 {
		t.Fatalf("HGETALL batch values = %#v; want one response", values)
	}
	metric := metricFromHash(values[0])
	if metric.RouteGroup != "/api/ping" || metric.RequestCount != 7 {
		t.Fatalf("HGETALL metric = %#v; want preserved RESP array", metric)
	}
}

func TestRedisClientConfigurationAndErrorPaths(t *testing.T) {
	server := newTestRESPServer(t)
	client := NewRedisClient(RedisClientConfig{
		Addr:         server.listener.Addr().String(),
		Timeout:      time.Second,
		PoolSize:     2,
		MinIdleConns: 9,
	})
	t.Cleanup(func() { _ = client.Close() })

	options := client.client.Options()
	if options.Protocol != 2 || options.MaxRetries != 0 || options.PoolSize != 2 || options.MinIdleConns != 2 {
		t.Fatalf("redis options = %#v; want RESP2, no retries, and bounded pool", options)
	}
	if _, err := client.Do(t.Context()); err == nil {
		t.Fatal("Do() empty command error = nil")
	}
	if values, err := client.DoBatch(t.Context()); err != nil || len(values) != 0 {
		t.Fatalf("DoBatch() empty = %#v, %v; want empty result", values, err)
	}
	if _, err := client.DoBatch(t.Context(), nil); err == nil {
		t.Fatal("DoBatch() empty command error = nil")
	}
	if _, err := client.Do(t.Context(), "FAIL"); err == nil {
		t.Fatal("Do() Redis error = nil")
	}
	values, err := client.DoBatch(t.Context(), []string{"GET", "missing"}, []string{"PING"})
	if err != nil || len(values) != 2 || values[0] != nil || values[1] != "OK" {
		t.Fatalf("DoBatch() mixed values = %#v, %v", values, err)
	}
	normalized := normalizeRedisValue([]interface{}{[]byte("a"), []interface{}{[]byte("b")}})
	if !reflect.DeepEqual(normalized, []interface{}{"a", []interface{}{"b"}}) {
		t.Fatalf("normalizeRedisValue() = %#v", normalized)
	}
	var nilClient *RedisClient
	if err := nilClient.Close(); err != nil {
		t.Fatalf("nil RedisClient.Close() = %v", err)
	}
}
