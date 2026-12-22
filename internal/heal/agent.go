package heal

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

func copyFileExact(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.WriteFile(dst, data, info.Mode().Perm())
}

// InstallHealAgentFiles mirrors desktop-injector.js installHealAgentFiles.
func InstallHealAgentFiles(plan *RegistrationPlan, verify func() error) error {
	agent := filepath.Dir(plan.ScriptPath)
	previous := agent + ".prev"
	if err := os.MkdirAll(filepath.Dir(agent), 0o755); err != nil {
		return err
	}
	staging, err := os.MkdirTemp(filepath.Dir(agent), filepath.Base(agent)+".tmp-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	stagedFiles := make([]string, 0, len(plan.FilesToCopy))
	for _, item := range plan.FilesToCopy {
		rel, err := filepath.Rel(agent, item.To)
		if err != nil {
			return err
		}
		staged := filepath.Join(staging, rel)
		if err := copyFileExact(item.From, staged); err != nil {
			return err
		}
		stagedFiles = append(stagedFiles, staged)
	}
	versionPath := filepath.Join(staging, "VERSION")
	if err := os.WriteFile(versionPath, []byte(asar.PatchVersion), 0o644); err != nil {
		return err
	}
	for i, item := range plan.FilesToCopy {
		fromBytes, err := os.ReadFile(item.From)
		if err != nil {
			return err
		}
		stagedBytes, err := os.ReadFile(stagedFiles[i])
		if err != nil {
			return err
		}
		if !bytes.Equal(fromBytes, stagedBytes) {
			return fmt.Errorf("Heal agent byte verification failed: %s", item.From)
		}
	}
	versionBytes, err := os.ReadFile(versionPath)
	if err != nil {
		return err
	}
	if !bytes.Equal([]byte(asar.PatchVersion), versionBytes) {
		return fmt.Errorf("Heal agent byte verification failed: VERSION")
	}

	if _, err := os.Stat(previous); err == nil {
		if _, err := os.Stat(agent); err == nil {
			return fmt.Errorf("Unresolved previous heal agent: %s", previous)
		}
		if err := os.Rename(previous, agent); err != nil {
			return err
		}
	}
	_, hadAgentErr := os.Stat(agent)
	hadAgent := hadAgentErr == nil
	if hadAgent {
		if err := os.Rename(agent, previous); err != nil {
			return err
		}
	}
	promoted := false
	fail := func(err error) error {
		if promoted {
			_ = os.Rename(agent, staging)
		}
		if hadAgent {
			_ = os.Rename(previous, agent)
		}
		return err
	}
	if err := os.Rename(staging, agent); err != nil {
		return fail(err)
	}
	promoted = true
	if verify != nil {
		if err := verify(); err != nil {
			return fail(err)
		}
	}
	if hadAgent {
		_ = os.RemoveAll(previous)
	}
	return nil
}

var reHealSelfCheck = regexp.MustCompile(`(?m)^state: patched\r?$`)

// CheckHealCopy mirrors desktop-injector.js checkHealCopy.
func CheckHealCopy(plan *RegistrationPlan, run platform.Runner) error {
	if run == nil {
		run = platform.DefaultRunner()
	}
	cwd, err := os.MkdirTemp("", "ccu-heal-check-")
	if err != nil {
		return fmt.Errorf("Standalone heal self-check failed: %s", err.Error())
	}
	defer os.Remove(cwd)
	args := []string{plan.ScriptPath, "--heal", "--dry-run"}
	var res platform.RunResult
	if plan.NodePath == "" {
		args = args[1:]
		if opt, ok := run.(platform.OptionRunner); ok {
			res = opt.RunWithOptions(plan.ScriptPath, args, platform.RunOptions{Cwd: cwd})
		} else {
			res = run.Run(plan.ScriptPath, args, nil)
		}
	} else if opt, ok := run.(platform.OptionRunner); ok {
		res = opt.RunWithOptions(plan.NodePath, args, platform.RunOptions{
			Cwd:        cwd,
			Env:        []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin"},
			ReplaceEnv: true,
		})
	} else {
		res = run.Run(plan.NodePath, args, []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin"})
	}
	if res.Error != nil || res.Status != 0 {
		msg := strings.TrimSpace(res.Stderr)
		if msg == "" {
			if res.Error != nil {
				msg = res.Error.Error()
			} else {
				msg = fmt.Sprintf("command failed with status %d", res.Status)
			}
		}
		return fmt.Errorf("Standalone heal self-check failed: %s", msg)
	}
	if !reHealSelfCheck.MatchString(res.Stdout) {
		got := strings.TrimSpace(res.Stdout)
		if got == "" {
			got = "(no output)"
		}
		return fmt.Errorf("Standalone heal self-check failed: expected state: patched, got %s", got)
	}
	return nil
}

// ManageOptions configures ManageHealAgent.
type ManageOptions struct {
	Platform      string
	Home          string
	Root          string
	SourceDir     string
	NodePath      string
	NativeAgent   string
	Label         string
	TaskName      string
	PrintOnly     bool
	Purge         bool
	AllowUntested bool
	Stdout        func(string)
	Env           func(string) string
	Run           platform.Runner
	Locate        func() *locate.Install
	CheckPatchFn  func(asarPath, expected string) asar.CheckResult
}

// ManageHealAgent mirrors desktop-injector.js manageHealAgent.
func ManageHealAgent(command string, opts ManageOptions) error {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.Env == nil {
		opts.Env = os.Getenv
	}
	if opts.Root == "" {
		opts.Root = locate.CcuRoot(opts.Platform, opts.Home, opts.Env)
	}
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.TaskName == "" {
		opts.TaskName = WinTaskName
	}
	if opts.NodePath == "" && opts.NativeAgent == "" {
		opts.NodePath = DefaultNodePath(opts.Env)
	}
	if opts.Stdout == nil {
		opts.Stdout = func(line string) { fmt.Println(line) }
	}
	if opts.Run == nil {
		opts.Run = platform.DefaultRunner()
	}
	if opts.Platform != "darwin" {
		if !(opts.Platform == "win32" && opts.AllowUntested) {
			return fmt.Errorf("%s requires macOS LaunchAgents. Windows support is untested; pass --i-know-this-is-untested to continue.", command)
		}
	}

	if command == "--disable-heal" {
		plistPath := LaunchAgentPath(opts.Home, opts.Label)
		agent := filepath.Join(opts.Root, "heal-agent")
		if opts.Platform == "win32" {
			if opts.PrintOnly {
				opts.Stdout("Would unregister " + opts.TaskName + " scheduled tasks")
			} else {
				res := UnregisterHealScheduler(UnregisterOptions{Platform: opts.Platform, TaskName: opts.TaskName, Run: opts.Run})
				if !res.Removed {
					return fmt.Errorf("could not unregister scheduled tasks")
				}
			}
		} else if _, err := os.Stat(plistPath); err != nil {
			opts.Stdout("No heal LaunchAgent registered.")
		} else if opts.PrintOnly {
			opts.Stdout(fmt.Sprintf(`Would run launchctl unload "%s" then delete that plist.`, plistPath))
		} else {
			UnregisterHealScheduler(UnregisterOptions{
				Platform: opts.Platform, Label: opts.Label, TaskName: opts.TaskName,
				Homedir: opts.Home, Run: opts.Run,
			})
			opts.Stdout("Removed heal LaunchAgent: " + plistPath)
		}
		if opts.Purge {
			if opts.PrintOnly {
				opts.Stdout("Would remove " + agent)
				return nil
			}
			if err := os.RemoveAll(agent); err != nil {
				return err
			}
			opts.Stdout("Removed heal agent: " + agent)
		}
		return nil
	}

	if opts.NativeAgent == "" {
		if !filepath.IsAbs(opts.NodePath) {
			return fmt.Errorf("Node path must be absolute.")
		}
		info, statErr := os.Stat(opts.NodePath)
		_, executable := IsExecutableFile(opts.NodePath)
		if statErr != nil || !info.Mode().IsRegular() || !executable {
			return fmt.Errorf("Node path is not executable: %s", opts.NodePath)
		}
	}
	locateFn := opts.Locate
	if locateFn == nil {
		locateFn = func() *locate.Install {
			return locate.ResolveInstall(locate.Deps{Platform: opts.Platform, Home: opts.Home, Env: opts.Env})
		}
	}
	install := locateFn()
	asarPath := ""
	if install != nil {
		asarPath = install.AsarPath
	}
	checkFn := opts.CheckPatchFn
	if checkFn == nil {
		checkFn = asar.CheckPatch
	}
	patchResult := checkFn(asarPath, asar.PatchVersion)
	if patchResult.State != "patched" {
		return fmt.Errorf("Cannot enable heal: Claude must be patched (state: %s).", patchResult.State)
	}
	_, err := EnableHealScheduler(EnableOptions{
		Platform: opts.Platform, Home: opts.Home, Root: opts.Root,
		SourceDir: opts.SourceDir, NodePath: opts.NodePath, NativeAgent: opts.NativeAgent,
		Label: opts.Label, TaskName: opts.TaskName,
		PrintOnly: opts.PrintOnly,
		SelfCheck: true, AllowUntested: opts.AllowUntested,
		Stdout: opts.Stdout, Env: opts.Env, Run: opts.Run,
	})
	return err
}

// EnableOptions configures EnableHealScheduler.
type EnableOptions struct {
	Platform      string
	Home          string
	Root          string
	SourceDir     string
	NodePath      string
	NativeAgent   string
	Label         string
	TaskName      string
	PrintOnly     bool
	SelfCheck     bool
	AllowUntested bool
	Stdout        func(string)
	Env           func(string) string
	Run           platform.Runner
}

// EnableResult mirrors enableHealScheduler's return value.
type EnableResult struct {
	Platform   string
	Registered bool
	PrintOnly  bool
	Plan       *RegistrationPlan
	PlistPath  string
	TaskNames  []string
	TR         string
	Reason     string
}

// EnableHealScheduler mirrors desktop-injector.js enableHealScheduler.
func EnableHealScheduler(opts EnableOptions) (EnableResult, error) {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.Env == nil {
		opts.Env = os.Getenv
	}
	if opts.Root == "" {
		opts.Root = locate.CcuRoot(opts.Platform, opts.Home, opts.Env)
	}
	if opts.NodePath == "" && opts.NativeAgent == "" {
		opts.NodePath = DefaultNodePath(opts.Env)
	}
	if opts.Stdout == nil {
		opts.Stdout = func(line string) { fmt.Println(line) }
	}
	if opts.Run == nil {
		opts.Run = platform.DefaultRunner()
	}
	plan, err := BuildHealRegistrationPlan(PlanOptions{
		Platform: opts.Platform, SourceDir: opts.SourceDir, Root: opts.Root,
		NativeAgent: opts.NativeAgent, NodePath: opts.NodePath, Home: opts.Home, Label: opts.Label,
		TaskName: opts.TaskName, Env: opts.Env,
	})
	if err != nil {
		return EnableResult{}, err
	}
	if opts.NativeAgent != "" {
		opts.SelfCheck = true
	}
	if opts.PrintOnly {
		if opts.NativeAgent != "" {
			opts.Stdout(fmt.Sprintf("After copying, before registration: %q --heal --dry-run", plan.ScriptPath))
		} else if opts.SelfCheck {
			opts.Stdout(fmt.Sprintf(`After copying, before registration: "%s" "%s" --heal --dry-run (isolated temporary directory)`, opts.NodePath, plan.ScriptPath))
		}
		opts.Stdout(FormatHealRegistrationPreview(plan))
		return EnableResult{Platform: opts.Platform, Registered: false, PrintOnly: true, Plan: plan}, nil
	}
	if err := InstallHealAgentFiles(plan, func() error {
		if !opts.SelfCheck {
			return nil
		}
		return CheckHealCopy(plan, opts.Run)
	}); err != nil {
		return EnableResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(plan.LogPath), 0o755); err != nil {
		return EnableResult{}, err
	}
	res, err := RegisterHealScheduler(RegisterOptions{
		Platform: opts.Platform, NodePath: plan.NodePath, ScriptPath: plan.ScriptPath,
		LogPath: plan.LogPath, Label: opts.Label, TaskName: opts.TaskName,
		Homedir: opts.Home, Run: opts.Run,
	})
	if err != nil {
		return EnableResult{}, err
	}
	label := res.PlistPath
	if label == "" {
		label = strings.Join(res.TaskNames, ", ")
	}
	opts.Stdout("Enabled self-heal scheduler: " + label)
	return EnableResult{
		Platform: opts.Platform, Registered: res.Registered, Plan: plan,
		PlistPath: res.PlistPath, TaskNames: res.TaskNames, TR: res.TR, Reason: res.Reason,
	}, nil
}
