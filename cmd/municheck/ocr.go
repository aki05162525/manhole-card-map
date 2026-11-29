package main

import (
	"errors"
	"fmt"
	"strings"
)

// checkOCRResolved は、ocrcheck が確認待ちとした行が残っていれば照合を止める。
// 座標を外すだけでは誤読した番号が残り、下流で確認済みの蓋として扱われるため。
func checkOCRResolved(cards []card) error {
	var lines []string
	for _, c := range cards {
		if len(c.Reasons) > 0 && !c.Reviewed {
			lines = append(lines, fmt.Sprintf("行 %d %s: %s", c.Index, c.Image, strings.Join(c.Reasons, "、")))
		}
	}
	if len(lines) == 0 {
		return nil
	}
	return errors.New("OCR の確認待ちが残っている。上書き記録で確認してから ocrcheck を実行し直す:\n" + strings.Join(lines, "\n"))
}

// distributionResult は蓋の行から配布場所の行を作る。行政区域の食い違い（TargetConflict）は配布場所にも当てはまるので残し、
// 蓋の座標に付いた以前の距離検査の履歴（FarPreviously）は持ち越さない。
func distributionResult(r result, g geocoded, s source, geoPath string) result {
	r.Kind = "distribution"
	r.Lat = g.Result.Lat
	r.Lng = g.Result.Lon
	r.CoordinateSource = geoPath
	r.Printed = ""
	r.Query = g.Query.Input
	r.Level = g.Result.Level
	r.Source = &s
	r.FarPreviously = false
	return r
}
