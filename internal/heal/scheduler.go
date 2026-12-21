package heal

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

const (
	LaunchAgentLabel = "com.claude-count-usage.heal"
	WinTaskName      = "ClaudeCountUsage-Heal"
)

// EscapeXml mirrors escapeXml.
func EscapeXml(value string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;")
	return r.Replace(value)
}

// LaunchAgentOptions configures buildLaunchAgentPlist.
type LaunchAgentOptions struct {
	Label            string
	ProgramArguments []string
	LogPath          string
	StartInterval    float64
	ThrottleInterval float64
	WatchPaths       []string
}

// DefaultLaunchAgentOptions mirrors the Node defaults.
func DefaultLaunchAgentOptions() LaunchAgentOptions {
	return LaunchAgentOptions{
		Label:            LaunchAgentLabel,
		StartInterval:    1800,
		ThrottleInterval: 60,
		WatchPaths:       []string{"/Applications"},
	}
}

func roundPositiveOr(v float64, fallback float64) int {
	if v == 0 {
		v = fallback
	}
	if v < 1 {
		v = 1
	}
	// math.Round half away from zero, matching JS Math.round for positive numbers.
	if v < 0 {
		return int(v - 0.5)
	}
	return int(v + 0.5)
}

// BuildLaunchAgentPlist mirrors scheduler.js buildLaunchAgentPlist.
func BuildLaunchAgentPlist(opts LaunchAgentOptions) string {
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.WatchPaths == nil {
		opts.WatchPaths = []string{"/Applications"}
	}
	if opts.StartInterval == 0 {
		opts.StartInterval = 1800
	}
	if opts.ThrottleInterval == 0 {
		opts.ThrottleInterval = 60
	}
	argsXml := make([]string, len(opts.ProgramArguments))
	for i, arg := range opts.ProgramArguments {
		argsXml[i] = "    <string>" + EscapeXml(arg) + "</string>"
	}
	watchXml := make([]string, len(opts.WatchPaths))
	for i, p := range opts.WatchPaths {
		watchXml[i] = "    <string>" + EscapeXml(p) + "</string>"
	}
	lines := []string{
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
		`<plist version="1.0">`,
		`<dict>`,
		`  <key>Label</key>`,
		`  <string>` + EscapeXml(opts.Label) + `</string>`,
		`  <key>ProgramArguments</key>`,
		`  <array>`,
		strings.Join(argsXml, "\n"),
		`  </array>`,
		`  <key>RunAtLoad</key>`,
		`  <true/>`,
		`  <key>StartInterval</key>`,
		fmt.Sprintf(`  <integer>%d</integer>`, roundPositiveOr(opts.StartInterval, 1800)),
		`  <key>ThrottleInterval</key>`,
		fmt.Sprintf(`  <integer>%d</integer>`, roundPositiveOr(opts.ThrottleInterval, 60)),
		`  <key>WatchPaths</key>`,
		`  <array>`,
		strings.Join(watchXml, "\n"),
		`  </array>`,
		`  <key>StandardOutPath</key>`,
		`  <string>` + EscapeXml(opts.LogPath) + `</string>`,
		`  <key>StandardErrorPath</key>`,
		`  <string>` + EscapeXml(opts.LogPath) + `</string>`,
		`</dict>`,
		`</plist>`,
		``,
	}
	return strings.Join(lines, "\n")
}

// QuoteWinArg mirrors quoteWinArg.
func QuoteWinArg(value string) string {
	return `"` + strings.ReplaceAll(value, `"`, `\"`) + `"`
}

// SchtasksCommands mirrors buildSchtasksCommands.
type SchtasksCommands struct {
	TR             string
	TaskNames      []string
	CreateCommands [][]string
	DeleteCommands [][]string
}

func agentArgs(node, program string) []string {
	if node == "" {
		return []string{program, "--heal"}
	}
	return []string{node, program, "--heal"}
}

func BuildSchtasksCommands(taskName, nodePath, scriptPath string, intervalMinutes int) SchtasksCommands {
	if taskName == "" {
		taskName = WinTaskName
	}
	if intervalMinutes == 0 {
		intervalMinutes = 30
	}
	tr := QuoteWinArg(scriptPath) + " --heal"
	if nodePath != "" {
		tr = QuoteWinArg(nodePath) + " " + tr
	}
	logon := taskName + "-Logon"
	interval := taskName + "-Interval"
	return SchtasksCommands{
		TR:        tr,
		TaskNames: []string{logon, interval},
		CreateCommands: [][]string{
			{"/Create", "/F", "/TN", logon, "/SC", "ONLOGON", "/TR", tr},
			{"/Create", "/F", "/TN", interval, "/SC", "MINUTE", "/MO", fmt.Sprintf("%d", intervalMinutes), "/TR", tr},
		},
		DeleteCommands: [][]string{
			{"/Delete", "/F", "/TN", logon},
			{"/Delete", "/F", "/TN", interval},
		},
	}
}

// LaunchAgentPath mirrors scheduler.js launchAgentPath.
func LaunchAgentPath(homedir, label string) string {
	if label == "" {
		label = LaunchAgentLabel
	}
	return filepath.Join(homedir, "Library", "LaunchAgents", label+".plist")
}

// RegisterHealScheduler mirrors registerHealScheduler.
type RegisterOptions struct {
	Platform   string
	NodePath   string
	ScriptPath string
	LogPath    string
	Label      string
	TaskName   string
	Homedir    string
	Run        platform.Runner
}

type RegisterResult struct {
	Platform   string
	Registered bool
	Reason     string
	PlistPath  string
	TaskNames  []string
	TR         string
}

func RegisterHealScheduler(opts RegisterOptions) (RegisterResult, error) {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.TaskName == "" {
		opts.TaskName = WinTaskName
	}
	if opts.ScriptPath == "" {
		return RegisterResult{}, errors.New("scriptPath is required to register heal scheduler")
	}
	if opts.Run == nil {
		opts.Run = platform.DefaultRunner()
	}
	if opts.Platform == "darwin" {
		plistPath := LaunchAgentPath(opts.Homedir, opts.Label)
		_ = os.MkdirAll(filepath.Dir(plistPath), 0o755)
		logPath := opts.LogPath
		if logPath == "" {
			logPath = filepath.Join(opts.Homedir, "Library", "Application Support", "ClaudeCountUsage", "logs", "heal-launchd.log")
		}
		plist := BuildLaunchAgentPlist(LaunchAgentOptions{
			Label:            opts.Label,
			ProgramArguments: agentArgs(opts.NodePath, opts.ScriptPath),
			LogPath:          logPath,
		})
		if err := os.WriteFile(plistPath, []byte(plist), 0o644); err != nil {
			return RegisterResult{}, err
		}
		opts.Run.Run("launchctl", []string{"unload", plistPath}, nil)
		res := opts.Run.Run("launchctl", []string{"load", plistPath}, nil)
		if res.Error != nil || res.Status != 0 {
			return RegisterResult{}, fmt.Errorf("launchctl load failed")
		}
		return RegisterResult{Platform: opts.Platform, Registered: true, PlistPath: plistPath}, nil
	}
	if opts.Platform == "win32" {
		// Windows Task Scheduler registration is untested on real Windows hardware.
		plan := BuildSchtasksCommands(opts.TaskName, opts.NodePath, opts.ScriptPath, 30)
		for _, args := range plan.CreateCommands {
			res := opts.Run.Run("schtasks", args, nil)
			if res.Error != nil || res.Status != 0 {
				return RegisterResult{}, fmt.Errorf("schtasks failed")
			}
		}
		return RegisterResult{Platform: opts.Platform, Registered: true, TaskNames: plan.TaskNames, TR: plan.TR}, nil
	}
	return RegisterResult{Platform: opts.Platform, Registered: false, Reason: "Unsupported platform: " + opts.Platform}, nil
}

// UnregisterHealScheduler mirrors unregisterHealScheduler.
type UnregisterOptions struct {
	Platform string
	Label    string
	TaskName string
	Homedir  string
	Run      platform.Runner
}

type UnregisterResult struct {
	Platform  string
	Removed   bool
	PlistPath string
	TaskNames []string
}

func UnregisterHealScheduler(opts UnregisterOptions) UnregisterResult {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.TaskName == "" {
		opts.TaskName = WinTaskName
	}
	if opts.Run == nil {
		opts.Run = platform.DefaultRunner()
	}
	if opts.Platform == "darwin" {
		plistPath := LaunchAgentPath(opts.Homedir, opts.Label)
		if _, err := os.Stat(plistPath); err != nil {
			return UnregisterResult{Platform: opts.Platform, Removed: false}
		}
		opts.Run.Run("launchctl", []string{"unload", plistPath}, nil)
		_ = os.Remove(plistPath)
		return UnregisterResult{Platform: opts.Platform, Removed: true, PlistPath: plistPath}
	}
	if opts.Platform == "win32" {
		// Windows Task Scheduler deletion is untested on real Windows hardware.
		plan := BuildSchtasksCommands(opts.TaskName, "node", "desktop-injector.js", 30)
		removed := false
		for _, args := range plan.DeleteCommands {
			res := opts.Run.Run("schtasks", args, nil)
			if res.Error == nil && res.Status == 0 {
				removed = true
			}
		}
		return UnregisterResult{Platform: opts.Platform, Removed: removed, TaskNames: plan.TaskNames}
	}
	return UnregisterResult{Platform: opts.Platform, Removed: false}
}
