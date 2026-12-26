// Copyright (c) Michael Cook <michael@waxrat.com> All rights reserved.

'use strict';

import GObject from 'gi://GObject';
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St';
import Shell from 'gi://Shell'
import Meta from 'gi://Meta'

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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

    async _activated() {
        log('setwin: _activated...');

        try {
            await this._placeWindows();
        } catch (e) {
            this._showError(e.message);
            log('setwin: _activated...done');
            return;
        }

        this._clearError();
        log('setwin: _activated...done');
    }

    /*
      The placement code lives in place.js, re-imported on every activation
      so editing it takes effect without logging out.  GJS caches modules by
      URL, so the mtime query makes an edited file a new module.  Prefer the
      source tree copy, so edits there are live; fall back to the installed
      copy bundled with the extension.
     */
    async _placeWindows() {
        let src_path = GLib.build_filenamev(
            [GLib.get_home_dir(), 'src/setwin@waxrat.com/place.js']);
        let file = Gio.File.new_for_path(src_path);
        if (!file.query_exists(null))
            file = Gio.File.new_for_uri(
                new URL('./place.js', import.meta.url).href);
        let info = file.query_info('time::modified',
                                   Gio.FileQueryInfoFlags.NONE, null);
        let mtime = info.get_modification_date_time().to_unix();
        log(`setwin: importing ${file.get_path()} mtime=${mtime}`);
        let {placeWindows} = await import(`${file.get_uri()}?mtime=${mtime}`);
        placeWindows();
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
