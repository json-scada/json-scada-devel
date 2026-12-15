//go:build !shadowfault

package main

// Release builds carry no fault injection. See fault.go.
func fault(string) {}
