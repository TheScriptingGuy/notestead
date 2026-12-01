// SPDX-License-Identifier: AGPL-3.0-or-later

// dns-watch resolves the name `server` every 500 ms with Go's own resolver (the one Caddy uses) and logs one JSON line
// per lookup (docs/test-plans/DNS-2.md D2 and D3). It only observes: it never retries, waits or skips because of what it
// sees. Series, per nameserver of /etc/resolv.conf: ns=<ip>,q=ip (A and AAAA in parallel, 5 s context) and
// ns=<ip>,q=ip4 (A only); and resolv,q=ip (the default resolver with its own search, order and timeouts, 10 s context).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	interval    = 500 * time.Millisecond
	maxInFlight = 24
	target      = "server"
)

var (
	heartbeat = flag.String("heartbeat", "/tmp/dns-watch.heartbeat", "heartbeat file, touched on every tick")
	health    = flag.Bool("health", false, "exit 0 only when the heartbeat file is younger than 3 s")
	resolv    = flag.String("resolv", "/etc/resolv.conf", "the resolv.conf to report in the header")
)

type header struct {
	Probe       string   `json:"probe"`
	Go          string   `json:"go"`
	IntervalMs  int      `json:"interval_ms"`
	Nameservers []string `json:"nameservers"`
	Search      []string `json:"search"`
	Options     []string `json:"options"`
	Started     int64    `json:"started"`
}

type sample struct {
	T   int64   `json:"t"`
	S   string  `json:"s"`
	Ms  float64 `json:"ms"`
	Ok  bool    `json:"ok"`
	N   int     `json:"n"`
	Err *string `json:"err"`
}

type skipLine struct {
	T    int64  `json:"t"`
	S    string `json:"s"`
	Skip bool   `json:"skip"`
}

var out sync.Mutex

func emit(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	out.Lock()
	defer out.Unlock()
	os.Stdout.Write(append(b, '\n'))
}

func parseResolv(path string) (ns, search, options []string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		switch f[0] {
		case "nameserver":
			ns = append(ns, f[1])
		case "search", "domain":
			search = append(search, f[1:]...)
		case "options":
			options = append(options, f[1:]...)
		}
	}
	return
}

// class names the failure without its text.
func class(err error) *string {
	if err == nil {
		return nil
	}
	var dnsErr *net.DNSError
	var c string
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		c = "timeout"
	case errors.As(err, &dnsErr) && dnsErr.IsNotFound:
		c = "nxdomain"
	case errors.As(err, &dnsErr) && dnsErr.IsTimeout:
		c = "timeout"
	case strings.Contains(err.Error(), "refused"):
		c = "refused"
	case strings.Contains(err.Error(), "server misbehaving"):
		c = "other:servfail"
	default:
		c = "other:unknown"
	}
	return &c
}

func resolverFor(ns string) *net.Resolver {
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, network, net.JoinHostPort(ns, "53"))
		},
	}
}

type series struct {
	name     string
	resolver *net.Resolver
	network  string
	timeout  time.Duration
	inFlight atomic.Int32
}

func (s *series) tick(wg *sync.WaitGroup) {
	now := time.Now()
	t := now.UnixMilli()
	if s.inFlight.Load() >= maxInFlight {
		emit(skipLine{T: t, S: s.name, Skip: true})
		return
	}
	s.inFlight.Add(1)
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer s.inFlight.Add(-1)
		ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
		defer cancel()
		addrs, err := s.resolver.LookupNetIP(ctx, s.network, target)
		ms := float64(time.Since(now).Microseconds()) / 1000
		emit(sample{T: t, S: s.name, Ms: float64(int(ms*10+0.5)) / 10, Ok: err == nil, N: len(addrs), Err: class(err)})
	}()
}

func main() {
	flag.Parse()
	if *health {
		st, err := os.Stat(*heartbeat)
		if err != nil || time.Since(st.ModTime()) >= 3*time.Second {
			os.Exit(1)
		}
		return
	}
	ns, search, options := parseResolv(*resolv)
	emit(header{Probe: "dns-watch", Go: runtime.Version(), IntervalMs: int(interval / time.Millisecond), Nameservers: orEmpty(ns), Search: orEmpty(search), Options: orEmpty(options), Started: time.Now().UnixMilli()})

	var all []*series
	for _, n := range ns {
		all = append(all,
			&series{name: fmt.Sprintf("ns=%s,q=ip", n), resolver: resolverFor(n), network: "ip", timeout: 5 * time.Second},
			&series{name: fmt.Sprintf("ns=%s,q=ip4", n), resolver: resolverFor(n), network: "ip4", timeout: 5 * time.Second},
		)
	}
	all = append(all, &series{name: "resolv,q=ip", resolver: &net.Resolver{PreferGo: true}, network: "ip", timeout: 10 * time.Second})

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var wg sync.WaitGroup
	for {
		touch()
		for _, s := range all {
			s.tick(&wg)
		}
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
	}
}

func orEmpty(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func touch() {
	now := time.Now()
	if err := os.WriteFile(*heartbeat, []byte{'.'}, 0o644); err == nil {
		os.Chtimes(*heartbeat, now, now)
	}
}
