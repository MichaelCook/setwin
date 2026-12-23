// Copyright (c) Michael Cook <michael@waxrat.com> All rights reserved.

'use strict';

import GObject from 'gi://GObject';
import GLib from 'gi://GLib'
import St from 'gi://St';
import Shell from 'gi://Shell'
import Meta from 'gi://Meta'

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

class Rule {
    constructor(wmclass, title, workspace, monitor, x, y, width, height, above, max_match) {
        this.wmclass = wmclass === undefined ? undefined : new RegExp(wmclass);
        this.title = title === undefined ? undefined : new RegExp(title);
        this.workspace = workspace; // 0-based, -1 means sticky (i.e., all workspaces)
        this.monitor = monitor;     // 0-based monitor index
        this.x = x;
        this.y = y;
        this.width = width;     // 0 to maximize
        this.height = height;   // 0 to maximize
        this.above = above;     // "Always on top"
        this.max_match = max_match;
    }
}

Rule.prototype.toString = function() {
  return `Rule(${this.wmclass},${this.title},${this.workspace},${this.monitor},` +
         `${this.x},${this.y},${this.width},${this.height},` +
         `${this.above},${this.max_match})`;
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, _('Setwin Indicator'));

        this._icon = new St.Icon({
            icon_name: 'view-grid-symbolic',
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);

        this._placeItem = new PopupMenu.PopupMenuItem(_('Place windows'));
        this._placeItem.connect('activate', () => this._activated());
        this.menu.addMenuItem(this._placeItem);

        // Shows the last error; hidden when there isn't one.
        this._errorItem = new PopupMenu.PopupMenuItem('');
        this._errorItem.setSensitive(false);
        this._errorItem.hide();
        this.menu.addMenuItem(this._errorItem);
    }

    _activated() {
        log('setwin: _activated...');

        try {
            this._placeWindows();
        } catch (e) {
            this._showError(e.message);
            log('setwin: _activated...done');
            return;
        }

        this._clearError();
        log('setwin: _activated...done');
    }

    _placeWindows() {
        let home_dir = GLib.get_home_dir();
        let config_path = GLib.build_filenamev([home_dir, '.config/setwin.json']);

        let contents;
        try {
            contents = Shell.get_file_contents_utf8_sync(config_path);
        } catch (e) {
            throw new Error(`Cannot read ${config_path}: ${e.message}`);
        }

        let configs;
        try {
            configs = JSON.parse(contents);
        } catch (e) {
            throw new Error(`Bad JSON in ${config_path}: ${e.message}`);
        }

        if (!Array.isArray(configs))
            throw new Error(`${config_path}: expected a JSON array of rules`);

        /*
          Create the array of Rules objects from the `config_path` file
         */
        let rules = [];
        configs.forEach(function (cfg, index) {
            let wmclass = cfg['wmclass'];
            let title = cfg['title'];
            let workspace = cfg['workspace'];
            let monitor = cfg['monitor'];
            let x = cfg['x'];
            let y = cfg['y'];
            let width = cfg['width'];
            let height = cfg['height'];
            let above = cfg['above'];
            let max_match = cfg['max_match'];
            if (monitor !== undefined) {
                let n_monitors = global.display.get_n_monitors();
                if (!Number.isInteger(monitor) || monitor < 0 || monitor >= n_monitors)
                    throw new Error(`Rule ${index}: monitor ${monitor} is not a monitor index (0..${n_monitors - 1})`);
            }
            let rule;
            try {
                rule = new Rule(wmclass, title, workspace, monitor, x, y, width, height, above, max_match);
            } catch (e) {
                throw new Error(`Rule ${index}: ${e.message}`);
            }
            // log(`setwin: rule ${rule}`);
            rules.push(rule);
        });

        log(`setwin: Rule count ${rules.length}`);

        /*
          For each window, try to match each rule.
          If there's a match, then apply the rule's settings to that window
         */
        let actors = global.get_window_actors();
        log(`setwin: actors=${actors}`);
        actors.forEach(function (actor) {
            let mw = actor.meta_window
            let wmclass = mw.get_wm_class();
            let title = mw.get_title();
            log(`setwin: Window "${wmclass}" "${title}"`);

            rules.forEach(function (rule) {
                log(`setwin: Matching ${rule}`);

                if (rule.max_match !== undefined && rule.max_match == 0) {
                    log(`setwin: | exhausted max_match`);
                    return;
                }

                if (rule.wmclass !== undefined) {
                    if (!rule.wmclass.test(wmclass)) {
                        log(`setwin: | wmclass unmatched ${wmclass}`);
                        return;
                    }
                    log(`setwin: | wmclass matched ${wmclass}`);
                }

                if (rule.title !== undefined) {
                    if (!rule.title.test(title)) {
                        log(`setwin: | title unmatched ${title}`);
                        return;
                    }
                    log(`setwin: | title matched ${title}`);
                }

                log(`setwin: | | APPLY`);

                if (rule.max_match !== undefined)
                    --rule.max_match;

                if (rule.monitor !== undefined) {
                    log(`setwin: | | | monitor ${rule.monitor}`);
                    mw.move_to_monitor(rule.monitor);
                }

                let x = rule.x;
                let y = rule.y;
                let width = rule.width;
                let height = rule.height;

                if (width === 0 && height === 0) {
                    log(`setwin: | | | maximize both`);
                    mw.maximize(Meta.MaximizeFlags.BOTH);
                    x = y = width = height = undefined;
                } else if (width === 0) {
                    log(`setwin: | | | maximize horizontal`);
                    mw.unmaximize();
                    mw.maximize(Meta.MaximizeFlags.HORIZONTAL);
                    x = width = undefined;
                } else if (height === 0) {
                    log(`setwin: | | | maximize vertical`);
                    mw.unmaximize();
                    mw.maximize(Meta.MaximizeFlags.VERTICAL);
                    y = height = undefined;
                } else {
                    mw.unmaximize();
                }

                if (x !== undefined || y !== undefined || width !== undefined || height !== undefined) {
                    /*
                      Measure against the monitor the window is on.  If the
                      rule moved the window to another monitor, that is the
                      monitor it is on now.
                    */
                    let monitor_index = rule.monitor !== undefined ? rule.monitor : mw.get_monitor();
                    let geo = global.display.get_monitor_geometry(monitor_index);
                    log(`setwin: | | | monitor ${monitor_index} geometry ${geo.x} ${geo.y} ${geo.width} ${geo.height}`);
                    let monitor_x = geo.x;
                    let monitor_y = geo.y;
                    let monitor_width = geo.width;
                    let monitor_height = geo.height;

                    let old_x = actor.get_x();
                    let old_y = actor.get_y();
                    let old_width = actor.get_width();
                    let old_height = actor.get_height();
                    if (x === undefined)
                        x = old_x;
                    else if (x < 0)
                        x = monitor_x + monitor_width + x;
                    if (y === undefined)
                        y = old_y;
                    else if (y < 0)
                        y = monitor_y + monitor_height + y;
                    if (width === undefined)
                        width = old_width;
                    else if (width < 0)
                        width = monitor_width + width;
                    if (height === undefined)
                        height = old_height;
                    else if (height < 0)
                        height = monitor_height + height;
                    log(`setwin: | | | x ${old_x}->${x}, y ${old_y}->${y}, w ${old_width}->${width}, h ${old_height}->${height} (deferred)`);
                    /*
                      Resize on the next main-loop turn.  The unmaximize or
                      maximize above is still in flight (a Wayland configure
                      round-trip), so a resize issued now is dropped while
                      the window is still flagged maximized, and the
                      unmaximize's saved-rect restore lands instead.
                    */
                    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        try {
                            mw.move_resize_frame(true, x, y, width, height);
                        } catch (e) {
                            log(`setwin: resize failed for "${title}": ${e.message}`);
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }

                if (rule.workspace !== undefined) {
                    if (rule.workspace == -1) {
                        log(`setwin: | | | sticky`);
                        mw.stick();
                    } else {
                        mw.unstick();
                        log(`setwin: | | | workspace ${rule.workspace}`);

                        /* Create new workspaces if necessary */
                        let mgr = global.workspace_manager;
                        for (let i = mgr.n_workspaces; i <= rule.workspace; i++) {
                            log(`setwin: | | | add workspace ${i}`);
                            mgr.append_new_workspace(false, 0);
                        }

                        mw.change_workspace_by_index(rule.workspace, false);
                    }
                }

                if (rule.above !== undefined) {
                    if (rule.above) {
                        log(`setwin: | | | make_above`);
                        mw.make_above();
                    } else {
                        log(`setwin: | | | unmake_above`);
                        mw.unmake_above();
                    }
                }
            });
        });

        log('setwin: _placeWindows...done');
    }

    _showError(message) {
        log(`setwin: ERROR: ${message}`);
        this._icon.icon_name = 'dialog-error-symbolic';
        this._errorItem.label.text = message;
        this._errorItem.show();
        Main.notify('Setwin', `Failed to place windows: ${message}`);
    }

    _clearError() {
        this._icon.icon_name = 'view-grid-symbolic';
        this._errorItem.hide();
    }
});

export default class SetwinExtension extends Extension {
    enable() {
        this._indicator = new Indicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        Main.wm.addKeybinding('place-windows', this.getSettings(),
                              Meta.KeyBindingFlags.NONE,
                              Shell.ActionMode.NORMAL,
                              () => this._indicator._activated());
        log('setwin: enable')
    }

    disable() {
        log('setwin: disable')
        Main.wm.removeKeybinding('place-windows');
        this._indicator.destroy();
        this._indicator = null;
    }
}
