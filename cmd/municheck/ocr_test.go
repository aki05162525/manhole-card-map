package main

import (
	"strings"
	"testing"
)

func TestUnresolvedOCRStopsTheCheck(t *testing.T) {
	cards := []card{
		{Index: 3, Image: "13-104-A001.jpg"},
		{Index: 7, Image: "27-127-A001.jpg", Reasons: []string{"番号を読めない", "座標の信頼度が低い"}},
		{Index: 9, Image: "27-201-A001.jpg", Reasons: []string{"番号が画像名と違う"}, Reviewed: true},
	}
	err := checkOCRResolved(cards)
	if err == nil {
		t.Fatal("確認待ちの OCR 行があるのに照合を続けた")
	}
	for _, want := range []string{"7", "27-127-A001.jpg", "番号を読めない", "座標の信頼度が低い"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("エラーに %q がない: %v", want, err)
		}
	}
	if strings.Contains(err.Error(), "27-201-A001.jpg") {
		t.Errorf("確認済みの行までエラーに挙げた: %v", err)
	}
	if err := checkOCRResolved(cards[:1]); err != nil {
		t.Fatal(err)
	}
	if err := checkOCRResolved([]card{cards[0], cards[2]}); err != nil {
		t.Fatalf("確認済みの行で止めた: %v", err)
	}
}

func TestDistributionRowDropsLidDistanceHistory(t *testing.T) {
	lat, lng := 34.5, 135.5
	lid := result{Kind: "lid", Index: 7, Printed: "34°30'N", TargetConflict: true, FarPreviously: true}
	g := geocoded{}
	g.Query.Input = "大阪市北区1-1"
	g.Result.Lat, g.Result.Lon, g.Result.Level = &lat, &lng, "residential"
	s := source{Index: 7, Name: "市役所"}
	r := distributionResult(lid, g, s, "geo.json")
	if r.FarPreviously {
		t.Error("蓋の距離履歴を配布場所に持ち越した")
	}
	if !r.TargetConflict {
		t.Error("行政区域の食い違いを配布場所から落とした")
	}
	if r.Kind != "distribution" || r.Lat != &lat || r.Lng != &lng || r.Printed != "" || r.Query != g.Query.Input ||
		r.Level != "residential" || r.CoordinateSource != "geo.json" || r.Source == nil || r.Source.Name != "市役所" {
		t.Errorf("配布場所の行: %+v", r)
	}
	d := fixture(t)
	r = distributionResult(result{Kind: "lid", Code: "27-127-A001", FarPreviously: true,
		ByCode: check{Target: codeTarget(d, "27-127-A001")}, ByName: check{Target: codeTarget(d, "27-127-A001")}}, g, s, "geo.json")
	evaluate(d, &r, 50, "")
	if r.Review {
		t.Errorf("自治体が一致する配布場所を要確認にした: %+v", r)
	}
}
