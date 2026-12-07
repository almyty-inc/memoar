import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConnectAgentsView } from './ConnectAgents';

describe('connect agents', () => {
  it('gives the one command for the chosen agent and says what the agent can then do', async () => {
    const user = userEvent.setup();
    render(<ConnectAgentsView mcpEndpoint="https://api.example.invalid/v1/mcp" onMemory={vi.fn()} onSettings={vi.fn()} />);

    expect(screen.getByText('npx memoar integrate claude-code')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cursor' }));
    expect(screen.getByText('npx memoar integrate cursor')).toBeInTheDocument();

    expect(screen.getByText('Search past sessions.')).toBeInTheDocument();
    expect(screen.getByText('search_sessions')).toBeInTheDocument();
    expect(screen.getByText('export_project_memory')).toBeInTheDocument();
    expect(screen.getByText('https://api.example.invalid/v1/mcp')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Copy prompt: /u }).length).toBeGreaterThan(0);
  });
});
