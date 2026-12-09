// Icônes Lucide (licence ISC), intégrées au build sous forme de texte SVG.
import house from "lucide-static/icons/house.svg";
import shirt from "lucide-static/icons/shirt.svg";
import messageSquare from "lucide-static/icons/message-square.svg";
import repeat from "lucide-static/icons/repeat.svg";
import calendarClock from "lucide-static/icons/calendar-clock.svg";
import packageIcon from "lucide-static/icons/package.svg";
import archive from "lucide-static/icons/archive.svg";
import chartColumn from "lucide-static/icons/chart-column.svg";
import chartLine from "lucide-static/icons/chart-line.svg";
import boxes from "lucide-static/icons/boxes.svg";
import settings from "lucide-static/icons/settings.svg";
import stethoscope from "lucide-static/icons/stethoscope.svg";
import chevronsUpDown from "lucide-static/icons/chevrons-up-down.svg";
import plus from "lucide-static/icons/plus.svg";
import check from "lucide-static/icons/check.svg";
import copy from "lucide-static/icons/copy.svg";
import x from "lucide-static/icons/x.svg";
import maximize from "lucide-static/icons/maximize-2.svg";
import logOut from "lucide-static/icons/log-out.svg";

const RAW = { house, shirt, messageSquare, repeat, calendarClock, package: packageIcon, archive, chartColumn, chartLine, boxes, settings, stethoscope, chevronsUpDown, plus, check, copy, x, maximize, logOut };

// Classe "i", taille pilotée par le CSS, masquée aux lecteurs d'écran (le libellé est à côté).
export const icon = (name) =>
  RAW[name]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s(width|height)="[^"]*"/g, "")
    .replace(/class="[^"]*"/, 'class="i" aria-hidden="true"')
    .trim();
