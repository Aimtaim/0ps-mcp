"""npm starts this in place of a browser and passes the address to confirm.

npm prints that address with its identifier replaced by ***, so the line on
the terminal cannot be opened. This shows the address as npm holds it, on
the terminal only. Nothing is opened, stored or sent.
"""
import re
import sys


def main(args, screen="/dev/tty"):
    if len(args) != 2:
        return 2
    site, address = args
    # Only the expected site, and no character that a terminal would act on.
    if not address.startswith(site) or not re.fullmatch(r"https?://[!-~]{1,400}", address):
        return 2
    with open(screen, "w", encoding="ascii") as out:
        out.write("\nOpen this address in your browser and confirm the upload there:\n" + address + "\n\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
