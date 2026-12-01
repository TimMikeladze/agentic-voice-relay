import { createInterface, type Interface } from "node:readline/promises";

export interface PromptOptions {
  /** Accept every default and install without asking. */
  yes: boolean;
  /** Ask questions. False without a TTY. */
  interactive: boolean;
}

const color = (code: number) => (text: string) => process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text;
export const bold = color(1);
export const dim = color(2);
export const green = color(32);
export const yellow = color(33);
export const red = color(31);

export class Prompter {
  private rl?: Interface;
  constructor(readonly options: PromptOptions) {}

  private line() {
    return this.rl ??= createInterface({ input: process.stdin, output: process.stdout });
  }

  /** `auto` answers when there is no TTY and no --yes. */
  async confirm(question: string, { initial = true, auto = false } = {}): Promise<boolean> {
    if (this.options.yes) return true;
    if (!this.options.interactive) return auto;
    const answer = (await this.line().question(`${question} ${dim(initial ? "[Y/n]" : "[y/N]")} `)).trim().toLowerCase();
    return answer ? answer.startsWith("y") : initial;
  }

  async text(question: string, initial: string): Promise<string> {
    if (!this.options.interactive || this.options.yes) return initial;
    const answer = (await this.line().question(`${question} ${dim(`(${initial})`)} `)).trim();
    return answer || initial;
  }

  async select(question: string, choices: { value: string; label: string }[], initial = 0): Promise<string> {
    if (!this.options.interactive || this.options.yes) return choices[initial].value;
    console.log(question);
    choices.forEach(({ label }, index) => console.log(`  ${index + 1}. ${label}${index === initial ? dim(" (default)") : ""}`));
    for (;;) {
      const answer = (await this.line().question(dim("Choose a number: "))).trim();
      if (!answer) return choices[initial].value;
      const index = Number(answer) - 1;
      if (Number.isInteger(index) && choices[index]) return choices[index].value;
    }
  }

  close() {
    this.rl?.close();
  }
}
