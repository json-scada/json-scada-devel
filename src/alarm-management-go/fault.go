//go:build shadowfault

package main

import (
	"log"
	"os"
	"strconv"
	"strings"
	"time"
)

// K3 fault injection exists only in binaries built with -tags shadowfault.
// SHADOW_FAULT=point[@n][:pause] stops at the nth hit of point. Without
// :pause the process exits at once, like a crash. With :pause it waits until
// the file named by SHADOW_FAULT_RELEASE exists, then continues.
var faultHits = map[string]int{}

func fault(point string) {
	spec := os.Getenv("SHADOW_FAULT")
	pause := strings.HasSuffix(spec, ":pause")
	spec = strings.TrimSuffix(spec, ":pause")
	name, nth, _ := strings.Cut(spec, "@")
	if name != point {
		return
	}
	want := 1
	if nth != "" {
		var err error
		if want, err = strconv.Atoi(nth); err != nil || want < 1 {
			log.Fatal("invalid SHADOW_FAULT")
		}
	}
	faultHits[point]++
	if faultHits[point] != want {
		return
	}
	if !pause {
		log.Print("fault injected at " + point)
		os.Exit(86)
	}
	log.Print("fault paused at " + point)
	release := os.Getenv("SHADOW_FAULT_RELEASE")
	for {
		if _, err := os.Stat(release); err == nil {
			log.Print("fault released at " + point)
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}
