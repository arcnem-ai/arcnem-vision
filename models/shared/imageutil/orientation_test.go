package imageutil

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"runtime"
	"testing"
)

type byteOrder interface {
	binary.ByteOrder
	binary.AppendByteOrder
}

// withOrientation adds an EXIF segment with one tag to a JPEG.
func withOrientation(data []byte, order byteOrder, orientation uint16) []byte {
	mark := "MM"
	if order.Uint16([]byte{1, 0}) == 1 {
		mark = "II"
	}
	tiff := order.AppendUint32(order.AppendUint16([]byte(mark), 42), 8)
	tiff = order.AppendUint16(tiff, 1)
	tiff = order.AppendUint16(order.AppendUint16(tiff, 0x0112), 3)
	tiff = order.AppendUint16(order.AppendUint32(tiff, 1), orientation)
	tiff = append(tiff, 0, 0, 0, 0, 0, 0)
	segment := append([]byte("Exif\x00\x00"), tiff...)
	out := binary.BigEndian.AppendUint16([]byte{0xFF, 0xD8, 0xFF, 0xE1}, uint16(len(segment)+2))
	return append(append(out, segment...), data[2:]...)
}

func TestReencodedPhotoIsUpright(t *testing.T) {
	// Where the red top-left corner of the stored pixels is shown.
	corners := map[uint16][2]bool{ // right, bottom
		1: {false, false}, 2: {true, false}, 3: {true, true}, 4: {false, true},
		5: {false, false}, 6: {true, false}, 7: {true, true}, 8: {false, true},
	}
	stored := image.NewRGBA(image.Rect(0, 0, 64, 32))
	for y := range 32 {
		for x := range 64 {
			fill := color.RGBA{A: 255}
			if x < 16 && y < 16 {
				fill.R = 255
			}
			stored.SetRGBA(x, y, fill)
		}
	}
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, stored, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	for _, order := range []byteOrder{binary.LittleEndian, binary.BigEndian} {
		for orientation, corner := range corners {
			photo := withOrientation(plain.Bytes(), order, orientation)
			if got := JPEGOrientation(photo); got != int(orientation) {
				t.Fatalf("read orientation %d, want %d", got, orientation)
			}
			prepared, err := PrepareImageBytes(photo, "image/jpeg", PrepareOptions{Reencode: true})
			if err != nil {
				t.Fatal(err)
			}
			requireDecodedOutput(t, prepared, 64)
			if turned := prepared.FinalHeight == 64; turned != (orientation >= 5) {
				t.Fatalf("orientation %d gave %dx%d", orientation, prepared.FinalWidth, prepared.FinalHeight)
			}
			img, _, _ := image.Decode(bytes.NewReader(prepared.Data))
			x, y := 4, 4
			if corner[0] {
				x = prepared.FinalWidth - 5
			}
			if corner[1] {
				y = prepared.FinalHeight - 5
			}
			if r, _, _, _ := img.At(x, y).RGBA(); r < 0xC000 {
				t.Fatalf("orientation %d: the red corner is not at %d,%d", orientation, x, y)
			}
		}
	}
}

func TestJPEGOrientationOfDamagedData(t *testing.T) {
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, image.NewGray(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	photo := withOrientation(plain.Bytes(), binary.BigEndian, 6)
	if got := JPEGOrientation(plain.Bytes()); got != 1 {
		t.Fatalf("a JPEG without EXIF gave %d", got)
	}
	for length := range 38 { // the EXIF segment ends at byte 38
		if got := JPEGOrientation(photo[:length]); got != 1 {
			t.Fatalf("%d bytes gave %d", length, got)
		}
	}
	farOffset := bytes.Clone(photo)
	copy(farOffset[16:], []byte{0xFF, 0xFF, 0xFF, 0xFF})
	if got := JPEGOrientation(farOffset); got != 1 {
		t.Fatalf("an offset outside the data gave %d", got)
	}
}

// A phone photo has tens of megapixels, so it must be scaled before it is
// turned: a full-size RGBA copy needs 4 bytes for each of its pixels.
func TestTurningAPhotoNeedsNoFullSizeCopy(t *testing.T) {
	const width, height = 4000, 3000
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, image.NewGray(image.Rect(0, 0, width, height)), nil); err != nil {
		t.Fatal(err)
	}
	allocated := func(orientation uint16) uint64 {
		photo := withOrientation(plain.Bytes(), binary.BigEndian, orientation)
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		prepared, err := PrepareImageBytes(photo, "image/jpeg", PrepareOptions{Reencode: true, MaxDimension: 512})
		runtime.ReadMemStats(&after)
		if err != nil {
			t.Fatal(err)
		}
		requireDecodedOutput(t, prepared, 512)
		return after.TotalAlloc - before.TotalAlloc
	}
	upright := allocated(1)
	for orientation := uint16(2); orientation <= 8; orientation++ {
		if turned := allocated(orientation); turned > upright+width*height {
			t.Errorf("orientation %d allocated %d MB, an upright photo %d MB", orientation, turned>>20, upright>>20)
		}
	}
}

func TestUprightOnlyChangesATurnedPhoto(t *testing.T) {
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, image.NewGray(image.Rect(0, 0, 64, 32)), nil); err != nil {
		t.Fatal(err)
	}
	prepared, err := PrepareImageBytes(plain.Bytes(), "image/jpeg", PrepareOptions{Upright: true})
	if err != nil || prepared.Reencoded || prepared.Turned || !bytes.Equal(prepared.Data, plain.Bytes()) {
		t.Fatalf("an upright photo changed: %v", err)
	}
	turned := withOrientation(plain.Bytes(), binary.BigEndian, 6)
	prepared, err = PrepareImageBytes(turned, "image/jpeg", PrepareOptions{Upright: true})
	if err != nil || prepared.Turned || prepared.FinalWidth != 32 || prepared.FinalHeight != 64 || JPEGOrientation(prepared.Data) != 1 {
		t.Fatalf("a turned photo is not upright: %+v %v", prepared, err)
	}
	// A photo that cannot be decoded still goes to the model, marked as turned.
	cut := turned[:len(turned)-200]
	if prepared, err = PrepareImageBytes(cut, "image/jpeg", PrepareOptions{Upright: true}); err != nil || prepared.Reencoded || !prepared.Turned {
		t.Fatalf("a cut-off photo gave %+v %v", prepared, err)
	}
}
