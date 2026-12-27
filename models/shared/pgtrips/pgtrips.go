// Package pgtrips counts how often a program waits for PostgreSQL. Tests use it
// to hold a limit; no service does.
package pgtrips

import (
	"encoding/binary"
	"io"
	"net"
	"net/url"
	"sync/atomic"
	"testing"
)

// Counter counts the round trips of every connection that is opened with URL.
type Counter struct {
	// URL is the database's address through the counter.
	URL   string
	trips atomic.Int64
}

// New starts a counter in front of the database at databaseURL. It reads the
// requests on the wire, so it also counts what no query log of a client shows,
// such as the start and the end of a transaction.
func New(t testing.TB, databaseURL string) *Counter {
	t.Helper()
	address, err := url.Parse(databaseURL)
	if err != nil {
		t.Fatal("the database address is not a URL")
	}
	database := address.Host
	if address.Port() == "" {
		database = net.JoinHostPort(address.Hostname(), "5432")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })

	counter := &Counter{}
	address.Host = listener.Addr().String()
	query := address.Query()
	query.Set("sslmode", "disable")
	address.RawQuery = query.Encode()
	counter.URL = address.String()
	go func() {
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			go counter.serve(client, database)
		}
	}()
	return counter
}

// During returns the number of round trips while work ran.
func (c *Counter) During(work func()) int64 {
	before := c.trips.Load()
	work()
	return c.trips.Load() - before
}

func (c *Counter) serve(client net.Conn, database string) {
	defer client.Close()
	server, err := net.Dial("tcp", database)
	if err != nil {
		return
	}
	defer server.Close()
	go func() {
		_, _ = io.Copy(client, server)
		_ = client.Close()
	}()

	// The first message has no type. Every other one is a type and a length that
	// counts itself.
	if forward(server, client, nil) != nil {
		return
	}
	kind := make([]byte, 1)
	for {
		if _, err := io.ReadFull(client, kind); err != nil {
			return
		}
		// The client waits for an answer after a simple query and after a sync,
		// which ends an extended one.
		if kind[0] == 'Q' || kind[0] == 'S' {
			c.trips.Add(1)
		}
		if forward(server, client, kind) != nil {
			return
		}
	}
}

func forward(server io.Writer, client io.Reader, kind []byte) error {
	length := make([]byte, 4)
	if _, err := io.ReadFull(client, length); err != nil {
		return err
	}
	if _, err := server.Write(append(kind[:len(kind):len(kind)], length...)); err != nil {
		return err
	}
	_, err := io.CopyN(server, client, int64(binary.BigEndian.Uint32(length))-4)
	return err
}
