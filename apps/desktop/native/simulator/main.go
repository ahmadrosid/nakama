// Desktop simulator client for the pinned idb v1.8.0 proto/idb.proto.
// The field numbers below are limited to Connect, HID, VideoStream, and
// AccessibilityInfo.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/protobuf/encoding/protowire"
)

type message []byte
type codec struct{}

func (codec) Name() string                  { return "proto" }
func (codec) Marshal(v any) ([]byte, error) { return []byte(*v.(*message)), nil }
func (codec) Unmarshal(b []byte, v any) error {
	dst := v.(*message)
	*dst = append((*dst)[:0], b...)
	return nil
}

func bytesField(n protowire.Number, value []byte) message {
	return protowire.AppendBytes(protowire.AppendTag(nil, n, protowire.BytesType), value)
}
func intField(n protowire.Number, value uint64) message {
	return protowire.AppendVarint(protowire.AppendTag(nil, n, protowire.VarintType), value)
}
func doubleField(n protowire.Number, value float64) message {
	return protowire.AppendFixed64(protowire.AppendTag(nil, n, protowire.Fixed64Type), math.Float64bits(value))
}
func field(data []byte, n protowire.Number) []byte {
	for len(data) > 0 {
		number, kind, offset := protowire.ConsumeTag(data)
		if offset < 0 {
			return nil
		}
		data = data[offset:]
		if number == n && kind == protowire.BytesType {
			value, size := protowire.ConsumeBytes(data)
			if size < 0 {
				return nil
			}
			return value
		}
		size := protowire.ConsumeFieldValue(number, kind, data)
		if size < 0 {
			return nil
		}
		data = data[size:]
	}
	return nil
}

func uintField(data []byte, n protowire.Number) uint64 {
	for len(data) > 0 {
		number, kind, offset := protowire.ConsumeTag(data)
		if offset < 0 {
			return 0
		}
		data = data[offset:]
		if number == n && kind == protowire.VarintType {
			value, size := protowire.ConsumeVarint(data)
			if size >= 0 {
				return value
			}
			return 0
		}
		size := protowire.ConsumeFieldValue(number, kind, data)
		if size < 0 {
			return 0
		}
		data = data[size:]
	}
	return 0
}

const service = "/idb.CompanionService/"

func video(ctx context.Context, conn *grpc.ClientConn, output io.Writer) error {
	stream, err := conn.NewStream(ctx, &grpc.StreamDesc{ClientStreams: true, ServerStreams: true}, service+"video_stream")
	if err != nil {
		return err
	}
	// H.264 (format 0) at full scale: 30 fps, 8 Mbps, a key frame every 2 s.
	// The panel decodes it with WebCodecs, so it stays sharp on Retina.
	start := append(intField(2, 30), intField(3, 0)...)
	start = append(start, doubleField(5, 1)...)
	start = append(start, doubleField(6, 8_000_000)...)
	start = append(start, doubleField(7, 2)...)
	request := bytesField(1, start)
	if err := stream.SendMsg(&request); err != nil {
		return err
	}
	for {
		var reply message
		if err := stream.RecvMsg(&reply); err != nil {
			return err
		}
		if chunk := field(field(reply, 2), 2); len(chunk) > 0 {
			if _, err := output.Write(chunk); err != nil {
				return err
			}
		}
	}
}

func press(action message) []message {
	down := bytesField(1, action)
	up := append(bytesField(1, action), intField(2, 1)...)
	return []message{bytesField(1, down), bytesField(3, doubleField(1, 0.035)), bytesField(1, up)}
}

func events(action string, payload json.RawMessage, width, height float64) ([]message, error) {
	switch action {
	case "tap", "swipe":
		var points []float64
		length := 2
		if action == "swipe" {
			length = 4
		}
		if json.Unmarshal(payload, &points) != nil || len(points) != length {
			return nil, errors.New("invalid gesture")
		}
		for _, value := range points {
			if math.IsNaN(value) || value < 0 || value > 1 {
				return nil, errors.New("invalid coordinate")
			}
		}
		location := append(doubleField(1, points[0]*width), doubleField(2, points[1]*height)...)
		if action == "tap" {
			return press(bytesField(1, bytesField(1, location))), nil
		}
		end := append(doubleField(1, points[2]*width), doubleField(2, points[3]*height)...)
		swipe := append(bytesField(1, location), bytesField(2, end)...)
		swipe = append(swipe, doubleField(6, 0.22)...)
		return []message{bytesField(2, swipe)}, nil
	case "text":
		var value string
		if json.Unmarshal(payload, &value) != nil || len(value) == 0 || len(value) > 256 {
			return nil, errors.New("invalid text")
		}
		text := append(bytesField(1, []byte(value)), bytesField(2, []byte("US"))...)
		return []message{bytesField(9, text)}, nil
	case "home":
		return press(bytesField(2, intField(1, 1))), nil
	case "key":
		var key string
		if json.Unmarshal(payload, &key) != nil {
			return nil, errors.New("invalid key")
		}
		keys := map[string]uint64{"Backspace": 42, "Delete": 76, "Enter": 40, "ArrowLeft": 80, "ArrowRight": 79, "ArrowUp": 82, "ArrowDown": 81}
		code, ok := keys[key]
		if !ok {
			return nil, errors.New("unsupported key")
		}
		return press(bytesField(3, intField(1, code))), nil
	}
	return nil, errors.New("unknown action")
}

// rotate turns a portrait device left, and any other back to portrait. The
// video turns with it. get_orientation counts portrait as 1, and answers 0
// (unknown) for a new boot that never turned, which is portrait too; in
// set_orientation's HID values portrait is 0 and landscape left 2.
func rotate(ctx context.Context, conn *grpc.ClientConn) error {
	limited, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	empty, reply := message{}, message{}
	if err := conn.Invoke(limited, service+"get_orientation", &empty, &reply); err != nil {
		return err
	}
	next := uint64(0)
	if uintField(reply, 1) <= 1 {
		next = 2
	}
	request, done := intField(1, next), message{}
	return conn.Invoke(limited, service+"set_orientation", &request, &done)
}

// The largest element list that inspect passes on.
const maxElements = 256 * 1024

// inspect lists the elements on the screen as idb's flat JSON.
func inspect(ctx context.Context, conn *grpc.ClientConn) (json.RawMessage, error) {
	// The first read after a boot can take more than 10 s.
	limited, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, reply := message{}, message{}
	if err := conn.Invoke(limited, service+"accessibility_info", &request, &reply); err != nil {
		return nil, err
	}
	elements := field(reply, 1)
	if len(elements) > maxElements {
		return nil, errors.New("too many elements on the screen")
	}
	if !json.Valid(elements) {
		return nil, errors.New("invalid element list")
	}
	return elements, nil
}

func send(ctx context.Context, conn *grpc.ClientConn, action string, payload json.RawMessage, width, height float64) error {
	request, err := events(action, payload, width, height)
	if err != nil {
		return err
	}
	limited, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	stream, err := conn.NewStream(limited, &grpc.StreamDesc{ClientStreams: true}, service+"hid")
	if err != nil {
		return err
	}
	for _, event := range request {
		if err := stream.SendMsg(&event); err != nil {
			return err
		}
	}
	if err := stream.CloseSend(); err != nil {
		return err
	}
	var reply message
	return stream.RecvMsg(&reply)
}

func commands(ctx context.Context, conn *grpc.ClientConn, width, height float64) error {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024), 4096)
	replies := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var command []json.RawMessage
		var action string
		// A third value, true, says the screen shows landscape. idb then reads
		// touch points on the turned screen, so the long side is x.
		landscape := false
		var elements json.RawMessage
		var err error
		if json.Unmarshal(scanner.Bytes(), &command) != nil || len(command) < 2 || len(command) > 3 ||
			json.Unmarshal(command[0], &action) != nil ||
			(len(command) == 3 && json.Unmarshal(command[2], &landscape) != nil) {
			err = errors.New("invalid input message")
		} else if action == "rotate" {
			err = rotate(ctx, conn)
		} else if action == "inspect" {
			elements, err = inspect(ctx, conn)
		} else if landscape {
			err = send(ctx, conn, action, command[1], height, width)
		} else {
			err = send(ctx, conn, action, command[1], width, height)
		}
		reply := map[string]any{"ok": err == nil}
		if elements != nil {
			reply["elements"] = elements
		}
		if err != nil {
			reply["error"] = err.Error()
		}
		if err := replies.Encode(reply); err != nil {
			return err
		}
	}
	return scanner.Err()
}

func run() error {
	if len(os.Args) != 4 || os.Args[1] != "combined" {
		return errors.New("usage: nakama-simulator combined socket udid")
	}
	conn, err := grpc.NewClient("unix://"+os.Args[2], grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.ForceCodec(codec{}), grpc.MaxCallRecvMsgSize(2*1024*1024)))
	if err != nil {
		return err
	}
	defer conn.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	connect, finish := context.WithTimeout(ctx, 10*time.Second)
	empty, reply := message{}, message{}
	err = conn.Invoke(connect, service+"connect", &empty, &reply)
	finish()
	if err != nil {
		return err
	}
	if !strings.EqualFold(string(field(field(reply, 1), 1)), os.Args[3]) {
		return errors.New("companion target mismatch")
	}
	describe, endDescribe := context.WithTimeout(ctx, 5*time.Second)
	err = conn.Invoke(describe, service+"describe", &empty, &reply)
	endDescribe()
	if err != nil {
		return err
	}
	screen := field(field(reply, 1), 3)
	width, height := uintField(screen, 4), uintField(screen, 5)
	if width == 0 || height == 0 || width > 4096 || height > 4096 {
		return errors.New("invalid simulator dimensions")
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]uint64{"width": width, "height": height}); err != nil {
		return err
	}
	output := os.NewFile(3, "frames")
	if output == nil {
		return errors.New("missing frame pipe")
	}
	defer output.Close()
	done := make(chan error, 2)
	go func() { done <- video(ctx, conn, output) }()
	go func() { done <- commands(ctx, conn, float64(width), float64(height)) }()
	err = <-done
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
