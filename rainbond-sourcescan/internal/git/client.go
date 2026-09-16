package git

import (
	"context"
	"crypto/tls"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"strings"
	"sync"
	"time"

	git "github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/transport"
	"github.com/go-git/go-git/v5/plumbing/transport/client"
	githttp "github.com/go-git/go-git/v5/plumbing/transport/http"
	"github.com/sirupsen/logrus"
)

// dirLockManager 目录锁管理器，用于防止对同一目录的并发 Git 操作
type dirLockManager struct {
	locks sync.Map // key: directory path, value: *sync.Mutex
}

// globalDirLockManager 全局目录锁管理器实例
var globalDirLockManager = &dirLockManager{}

// getLock 获取指定目录的锁
func (m *dirLockManager) getLock(dir string) *sync.Mutex {
	lock, _ := m.locks.LoadOrStore(dir, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

// lock 对指定目录加锁
func (m *dirLockManager) lock(dir string) {
	mutex := m.getLock(dir)
	logrus.Debugf("Acquiring lock for directory: %s", dir)
	mutex.Lock()
	logrus.Debugf("Lock acquired for directory: %s", dir)
}

// unlock 对指定目录解锁
func (m *dirLockManager) unlock(dir string) {
	mutex := m.getLock(dir)
	mutex.Unlock()
	logrus.Debugf("Lock released for directory: %s", dir)
}

// CloneOptions contains options for cloning a repository
type CloneOptions struct {
	URL      string
	Branch   string
	Username string
	Password string
	Timeout  int // in minutes
}

// CloneOrPull clones or pulls a git repository
func CloneOrPull(opts CloneOptions, targetDir string) (*git.Repository, error) {
	// 对目录加锁，防止并发 Git 操作冲突
	globalDirLockManager.lock(targetDir)
	defer globalDirLockManager.unlock(targetDir)

	// 确保目标目录存在
	if err := os.MkdirAll(targetDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create target directory: %w", err)
	}

	// Check if .git directory exists
	gitDir := path.Join(targetDir, ".git")
	if _, err := os.Stat(gitDir); err == nil {
		// Repository exists, try to pull
		logrus.Infof("Repository exists at %s, attempting pull", targetDir)
		repo, err := pullRepository(opts, targetDir)
		if err == nil {
			return repo, nil
		}
		logrus.Warnf("Pull failed: %v, will try clone", err)
	}

	// Repository doesn't exist or pull failed, clone it
	logrus.Infof("Cloning repository to %s", targetDir)

	// Clean up target directory before clone
	if err := os.RemoveAll(targetDir); err != nil {
		return nil, fmt.Errorf("failed to clean target directory: %w", err)
	}
	if err := os.MkdirAll(targetDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to recreate target directory: %w", err)
	}

	// Try go-git first
	repo, err := cloneRepository(opts, targetDir)
	if err != nil {
		// If go-git fails with protocol error, try system git command as fallback
		if strings.Contains(err.Error(), "invalid pkt-len") ||
			strings.Contains(err.Error(), "git protocol error") {
			logrus.Warnf("go-git failed with protocol error, trying system git command as fallback")
			return cloneRepositoryWithSystemGit(opts, targetDir)
		}
		return nil, err
	}

	return repo, nil
}

// cloneRepository clones a git repository
func cloneRepository(opts CloneOptions, targetDir string) (*git.Repository, error) {
	// Normalize URL - only add .git if it's a proper repository URL without path
	originalURL := opts.URL
	if !strings.HasSuffix(opts.URL, ".git") && !strings.Contains(opts.URL, "?") {
		// Only add .git for simple URLs like github.com/user/repo
		parsedURL, err := url.Parse(opts.URL)
		if err == nil && parsedURL.Scheme != "" {
			pathParts := strings.Split(strings.Trim(parsedURL.Path, "/"), "/")
			// Only add .git if path looks like user/repo (2 parts, no file extension)
			if len(pathParts) == 2 && !strings.Contains(pathParts[1], ".") {
				opts.URL = opts.URL + ".git"
				logrus.Infof("Normalized URL from %s to %s", originalURL, opts.URL)
			}
		}
	}

	if opts.Timeout < 1 {
		opts.Timeout = 5 // default 5 minutes
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute*time.Duration(opts.Timeout))
	defer cancel()

	cloneOpts := &git.CloneOptions{
		URL:          opts.URL,
		SingleBranch: true,
		Tags:         git.NoTags,
		Depth:        1,
	}

	if opts.Branch != "" {
		cloneOpts.ReferenceName = plumbing.ReferenceName(fmt.Sprintf("refs/heads/%s", opts.Branch))
		logrus.Infof("Using branch: %s", opts.Branch)
	}

	// Setup authentication if credentials are provided
	if opts.Username != "" && opts.Password != "" {
		cloneOpts.Auth = &githttp.BasicAuth{
			Username: opts.Username,
			Password: opts.Password,
		}
		logrus.Infof("Using basic auth with username: %s", opts.Username)
	} else {
		logrus.Info("No authentication credentials provided")
	}

	// Custom HTTP client with TLS skip verify
	customClient := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
		Timeout: time.Minute * time.Duration(opts.Timeout),
	}

	// Handle GitHub proxy if needed
	if strings.Contains(opts.URL, "github.com") && os.Getenv("GITHUB_PROXY") != "" {
		proxyURL, err := url.Parse(os.Getenv("GITHUB_PROXY"))
		if err == nil {
			customClient.Transport = &http.Transport{
				Proxy:           http.ProxyURL(proxyURL),
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
			}
			logrus.Infof("Using GitHub proxy: %s", os.Getenv("GITHUB_PROXY"))
		}
	}

	client.InstallProtocol("https", githttp.NewClient(customClient))
	defer func() {
		client.InstallProtocol("https", githttp.DefaultClient)
	}()

	logrus.Infof("Cloning repository from %s (branch: %s, timeout: %dm)", opts.URL, opts.Branch, opts.Timeout)
	repo, err := git.PlainCloneContext(ctx, targetDir, false, cloneOpts)
	if err != nil {
		logrus.Errorf("Clone failed for URL %s: %v", opts.URL, err)
		// Clean up on error
		os.RemoveAll(targetDir)
		return nil, handleGitError(err, opts)
	}

	logrus.Infof("Successfully cloned repository to %s", targetDir)
	return repo, nil
}

// pullRepository pulls updates for an existing repository
func pullRepository(opts CloneOptions, targetDir string) (*git.Repository, error) {
	if opts.Timeout < 1 {
		opts.Timeout = 5
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute*time.Duration(opts.Timeout))
	defer cancel()

	repo, err := git.PlainOpen(targetDir)
	if err != nil {
		return nil, fmt.Errorf("failed to open repository: %w", err)
	}

	worktree, err := repo.Worktree()
	if err != nil {
		return nil, fmt.Errorf("failed to get worktree: %w", err)
	}

	pullOpts := &git.PullOptions{
		SingleBranch: true,
		Depth:        1,
	}

	if opts.Branch != "" {
		pullOpts.ReferenceName = plumbing.ReferenceName(fmt.Sprintf("refs/heads/%s", opts.Branch))
	}

	if opts.Username != "" && opts.Password != "" {
		pullOpts.Auth = &githttp.BasicAuth{
			Username: opts.Username,
			Password: opts.Password,
		}
	}

	logrus.Infof("Pulling repository at %s", targetDir)
	err = worktree.PullContext(ctx, pullOpts)
	if err != nil {
		if err == git.NoErrAlreadyUpToDate {
			logrus.Infof("Repository already up to date")
			return repo, nil
		}
		return nil, handleGitError(err, opts)
	}

	logrus.Infof("Successfully pulled repository")
	return repo, nil
}

// cloneRepositoryWithSystemGit clones using system git command as fallback
func cloneRepositoryWithSystemGit(opts CloneOptions, targetDir string) (*git.Repository, error) {
	logrus.Infof("Using system git command to clone %s", opts.URL)

	// Build git clone command
	args := []string{"clone"}

	// Add branch if specified
	if opts.Branch != "" {
		args = append(args, "--branch", opts.Branch)
	}

	// Add depth for shallow clone
	args = append(args, "--depth", "1", "--single-branch")

	// Build URL with credentials if provided
	cloneURL := opts.URL
	if opts.Username != "" && opts.Password != "" {
		parsedURL, err := url.Parse(opts.URL)
		if err == nil {
			parsedURL.User = url.UserPassword(opts.Username, opts.Password)
			cloneURL = parsedURL.String()
			logrus.Infof("Using authenticated URL for system git")
		}
	}

	args = append(args, cloneURL, targetDir)

	// Create command with timeout
	if opts.Timeout < 1 {
		opts.Timeout = 5
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute*time.Duration(opts.Timeout))
	defer cancel()

	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Env = append(os.Environ(),
		"GIT_SSL_NO_VERIFY=true",
		"GIT_TERMINAL_PROMPT=0", // Disable interactive prompts
	)

	logrus.Infof("Executing: git %v", strings.Join(args, " "))

	// Capture output
	output, err := cmd.CombinedOutput()
	if err != nil {
		logrus.Errorf("System git clone failed: %v, output: %s", err, string(output))
		return nil, fmt.Errorf("system git clone failed: %w, output: %s", err, string(output))
	}

	logrus.Infof("System git clone succeeded, output: %s", string(output))

	// Open the cloned repository with go-git for return value
	repo, err := git.PlainOpen(targetDir)
	if err != nil {
		logrus.Warnf("Failed to open cloned repository with go-git: %v (clone succeeded but can't open)", err)
		// Return success even if we can't open with go-git, as the clone succeeded
		return nil, nil
	}

	return repo, nil
}

// handleGitError handles git errors and returns user-friendly error messages
func handleGitError(err error, opts CloneOptions) error {
	errLower := strings.ToLower(err.Error())

	// Git protocol errors - usually caused by receiving HTML instead of Git protocol
	if strings.Contains(errLower, "invalid pkt-len") ||
		strings.Contains(errLower, "upload-pack") ||
		strings.Contains(errLower, "error decoding") {
		return fmt.Errorf("git protocol error (URL may be incorrect or server returned HTML instead of Git data): %s, error: %w", opts.URL, err)
	}

	// Network errors
	if strings.Contains(errLower, "dial tcp") ||
		strings.Contains(errLower, "connection refused") ||
		strings.Contains(errLower, "no route to host") ||
		strings.Contains(errLower, "i/o timeout") {
		return fmt.Errorf("network connection failed: %w", err)
	}

	// Timeout errors
	if strings.Contains(err.Error(), "context deadline exceeded") {
		return fmt.Errorf("git operation timeout: %w", err)
	}

	// Repository not found
	if err == transport.ErrRepositoryNotFound {
		return fmt.Errorf("repository not found: %s", opts.URL)
	}

	// Authentication required
	if err == transport.ErrAuthenticationRequired ||
		strings.Contains(errLower, "authentication required") ||
		strings.Contains(errLower, "unauthorized") {
		return fmt.Errorf("authentication required for repository: %s", opts.URL)
	}

	// Authorization failed
	if err == transport.ErrAuthorizationFailed ||
		strings.Contains(errLower, "403 forbidden") {
		return fmt.Errorf("authorization failed: insufficient permissions")
	}

	// Branch not found
	if err == plumbing.ErrReferenceNotFound ||
		strings.Contains(err.Error(), "couldn't find remote ref") {
		return fmt.Errorf("branch '%s' not found", opts.Branch)
	}

	// Empty repository
	if err == transport.ErrEmptyRemoteRepository {
		return fmt.Errorf("remote repository is empty")
	}

	// Repository already exists (shouldn't happen with our locking, but handle it)
	if strings.Contains(errLower, "repository already exists") {
		return fmt.Errorf("repository directory conflict: %w", err)
	}

	// Generic error
	return fmt.Errorf("git operation failed: %w", err)
}
