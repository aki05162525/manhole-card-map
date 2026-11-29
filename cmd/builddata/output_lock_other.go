//go:build !unix

package main

import (
	"fmt"
	"os"
)

func lockOutputDir(dir string) (*os.File, error) {
	return nil, fmt.Errorf("%s: output directory locking needs a Unix system", dir)
}
