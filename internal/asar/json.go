package asar

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Kind identifies the JSON type stored in a Value.
type Kind int

const (
	Null Kind = iota
	Bool
	Number
	String
	Array
	Object
)

// Field is one key/value pair of an ordered JSON object.
type Field struct {
	Key   string
	Value *Value
}

// Value is an ordered JSON value. Object member order is preserved so that
// archives reserialize with the same layout as Node's JSON.parse/JSON.stringify.
type Value struct {
	Kind Kind
	B    bool
	Num  float64
	Str  string
	Arr  []*Value
	Obj  []Field
}

func NewObject() *Value { return &Value{Kind: Object} }
func NewArray(items ...*Value) *Value {
	return &Value{Kind: Array, Arr: items}
}
func NewString(s string) *Value  { return &Value{Kind: String, Str: s} }
func NewNumber(n float64) *Value { return &Value{Kind: Number, Num: n} }
func NewBool(b bool) *Value      { return &Value{Kind: Bool, B: b} }
func NewNull() *Value            { return &Value{Kind: Null} }

// Get returns the value for key of an object.
func (v *Value) Get(key string) (*Value, bool) {
	if v == nil || v.Kind != Object {
		return nil, false
	}
	for _, f := range v.Obj {
		if f.Key == key {
			return f.Value, true
		}
	}
	return nil, false
}

// Has reports whether an object contains key.
func (v *Value) Has(key string) bool {
	_, ok := v.Get(key)
	return ok
}

// Set replaces an existing key in place or appends a new key, matching JS object
// assignment order semantics.
func (v *Value) Set(key string, value *Value) {
	if v == nil || v.Kind != Object {
		return
	}
	for i := range v.Obj {
		if v.Obj[i].Key == key {
			v.Obj[i].Value = value
			return
		}
	}
	v.Obj = append(v.Obj, Field{Key: key, Value: value})
}

// Delete removes a key from an object.
func (v *Value) Delete(key string) {
	if v == nil || v.Kind != Object {
		return
	}
	for i := range v.Obj {
		if v.Obj[i].Key == key {
			v.Obj = append(v.Obj[:i], v.Obj[i+1:]...)
			return
		}
	}
}

// Clone deep copies a value.
func (v *Value) Clone() *Value {
	if v == nil {
		return nil
	}
	out := *v
	if v.Kind == Array {
		out.Arr = make([]*Value, len(v.Arr))
		for i, item := range v.Arr {
			out.Arr[i] = item.Clone()
		}
		out.Obj = nil
	} else if v.Kind == Object {
		out.Obj = make([]Field, len(v.Obj))
		for i, f := range v.Obj {
			out.Obj[i] = Field{Key: f.Key, Value: f.Value.Clone()}
		}
		out.Arr = nil
	}
	return &out
}

// StringValue returns the string, or "" when the value is not a string.
func (v *Value) StringValue() (string, bool) {
	if v == nil || v.Kind != String {
		return "", false
	}
	return v.Str, true
}

// IntValue returns an integer from a Number or numeric String following JS
// parseInt/Number coercions where callers need them.
func (v *Value) IntValue() (int64, bool) {
	if v == nil {
		return 0, false
	}
	switch v.Kind {
	case Number:
		if math.IsNaN(v.Num) || math.IsInf(v.Num, 0) {
			return 0, false
		}
		return int64(v.Num), true
	case String:
		s := strings.TrimSpace(v.Str)
		if s == "" {
			return 0, false
		}
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			// Number.parseInt accepts a numeric prefix.
			end := 0
			if end < len(s) && (s[end] == '+' || s[end] == '-') {
				end++
			}
			start := end
			for end < len(s) && s[end] >= '0' && s[end] <= '9' {
				end++
			}
			if end == start {
				return 0, false
			}
			n, err = strconv.ParseInt(s[:end], 10, 64)
			if err != nil {
				return 0, false
			}
		}
		return n, true
	}
	return 0, false
}

// ParseJSON parses JSON while keeping object member order.
func ParseJSON(data []byte) (*Value, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	v, err := parseValue(dec)
	if err != nil {
		return nil, err
	}
	if tok, err := dec.Token(); err != io.EOF {
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("Unexpected token %v after JSON value", tok)
	}
	return v, nil
}

func parseValue(dec *json.Decoder) (*Value, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			obj := NewObject()
			for dec.More() {
				keyTok, err := dec.Token()
				if err != nil {
					return nil, err
				}
				key, ok := keyTok.(string)
				if !ok {
					return nil, errors.New("Invalid object key")
				}
				val, err := parseValue(dec)
				if err != nil {
					return nil, err
				}
				// JSON.parse keeps the last value for duplicate keys but preserves
				// the first key position; ordinary archives have unique keys.
				obj.Set(key, val)
			}
			end, err := dec.Token()
			if err != nil {
				return nil, err
			}
			if d, ok := end.(json.Delim); !ok || d != '}' {
				return nil, errors.New("Invalid object terminator")
			}
			return obj, nil
		case '[':
			arr := NewArray()
			for dec.More() {
				val, err := parseValue(dec)
				if err != nil {
					return nil, err
				}
				arr.Arr = append(arr.Arr, val)
			}
			end, err := dec.Token()
			if err != nil {
				return nil, err
			}
			if d, ok := end.(json.Delim); !ok || d != ']' {
				return nil, errors.New("Invalid array terminator")
			}
			return arr, nil
		default:
			return nil, fmt.Errorf("Invalid JSON delimiter %q", t)
		}
	case json.Number:
		f, err := strconv.ParseFloat(string(t), 64)
		if err != nil {
			return nil, err
		}
		return NewNumber(f), nil
	case string:
		return NewString(t), nil
	case bool:
		return NewBool(t), nil
	case nil:
		return NewNull(), nil
	default:
		return nil, fmt.Errorf("Invalid JSON token %v", tok)
	}
}

// StringifyJSON serializes a value like JSON.stringify(value) with no spacing.
func StringifyJSON(v *Value) string {
	var b strings.Builder
	writeJSON(&b, v, "", "", "\n")
	return b.String()
}

// StringifyJSONIndent serializes a value like JSON.stringify(value, null, indent).
func StringifyJSONIndent(v *Value, indent string) string {
	var b strings.Builder
	writeJSON(&b, v, indent, "", "\n")
	return b.String()
}

// MarshalCompact returns UTF-8 JSON bytes of v.
func MarshalCompact(v *Value) []byte { return []byte(StringifyJSON(v)) }

// MarshalIndent2 returns UTF-8 JSON bytes of v indented with two spaces, matching
// JSON.stringify(value, null, 2).
func MarshalIndent2(v *Value) []byte { return []byte(StringifyJSONIndent(v, "  ")) }

func writeJSON(b *strings.Builder, v *Value, indent, newline, _ string) {
	if v == nil {
		b.WriteString("null")
		return
	}
	switch v.Kind {
	case Null:
		b.WriteString("null")
	case Bool:
		if v.B {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case Number:
		b.WriteString(formatJSNumber(v.Num))
	case String:
		b.WriteString(quoteJSString(v.Str))
	case Array:
		if len(v.Arr) == 0 {
			b.WriteString("[]")
			return
		}
		b.WriteByte('[')
		if indent != "" {
			newline += indent
		}
		for i, item := range v.Arr {
			if i > 0 {
				b.WriteByte(',')
			}
			if indent != "" {
				b.WriteByte('\n')
				b.WriteString(newline)
			}
			writeJSON(b, item, indent, newline, "")
		}
		if indent != "" {
			b.WriteByte('\n')
			b.WriteString(strings.TrimSuffix(newline, indent))
		}
		b.WriteByte(']')
	case Object:
		if len(v.Obj) == 0 {
			b.WriteString("{}")
			return
		}
		b.WriteByte('{')
		if indent != "" {
			newline += indent
		}
		for i, f := range v.Obj {
			if i > 0 {
				b.WriteByte(',')
			}
			if indent != "" {
				b.WriteByte('\n')
				b.WriteString(newline)
			}
			b.WriteString(quoteJSString(f.Key))
			b.WriteByte(':')
			if indent != "" {
				b.WriteByte(' ')
			}
			writeJSON(b, f.Value, indent, newline, "")
		}
		if indent != "" {
			b.WriteByte('\n')
			b.WriteString(strings.TrimSuffix(newline, indent))
		}
		b.WriteByte('}')
	}
}

// quoteJSString mirrors JavaScript JSON.stringify string escaping: control
// characters, quote and backslash are escaped; non-ASCII text and U+2028/U+2029
// remain literal UTF-8.
func quoteJSString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&b, `\u%04x`, r)
			} else if r == utf8.RuneError {
				b.WriteRune(r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

// formatJSNumber formats a float64 close to ECMAScript Number::toString.
func formatJSNumber(f float64) string {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "null"
	}
	if f == 0 {
		return "0"
	}
	abs := math.Abs(f)
	if f == math.Trunc(f) && abs < 1e21 {
		return strconv.FormatFloat(f, 'f', 0, 64)
	}
	if abs >= 1e-6 && abs < 1e21 {
		return strconv.FormatFloat(f, 'f', -1, 64)
	}
	s := strconv.FormatFloat(f, 'e', -1, 64)
	// Go writes e-07 or e+21; JavaScript omits leading zero in exponent.
	if i := strings.IndexByte(s, 'e'); i >= 0 {
		mant := s[:i]
		exp := s[i+1:]
		sign := ""
		if len(exp) > 0 && (exp[0] == '+' || exp[0] == '-') {
			sign = string(exp[0])
			exp = exp[1:]
		}
		exp = strings.TrimLeft(exp, "0")
		if exp == "" {
			exp = "0"
		}
		return mant + "e" + sign + exp
	}
	return s
}
