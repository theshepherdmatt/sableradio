'use strict';

/**
 * Sable Radio Plugin v1.0.0
 *
 * Self-hosted internet radio station (AzuraCast), streamed in lossless
 * FLAC by default, with an MP3 fallback for low-bandwidth listening.
 */

var libQ = require('kew');
var https = require('https');

var SERVICE_NAME = 'sableradio';
var NOWPLAYING_URL = 'https://sableradio.uk/api/nowplaying/sable_radio';
var NOWPLAYING_POLL_MS = 10000;

module.exports = ControllerSableRadio;

function ControllerSableRadio(context) {
    var self = this;

    self.context = context;
    self.commandRouter = self.context.coreCommand;
    self.logger = self.context.logger;
    self.configManager = self.context.configManager;

    self.serviceName = SERVICE_NAME;

    self.currentUri = null;
    self.currentChannel = null;
    self.isPlaying = false;
    self.nowPlayingTimer = null;

    self.channels = {
        'flac': {
            name: 'Sable Radio',
            description: 'FLAC Lossless',
            genre: 'Sable Radio • Lossless Stream',
            streamUrl: 'https://sableradio.uk/listen/sable_radio/radio.flac',
            trackType: 'flac',
            samplerate: '44.1 kHz',
            bitdepth: '16 bit',
            icon: 'fa fa-diamond'
        },
        'mp3': {
            name: 'Sable Radio (MP3)',
            description: 'MP3 192k Compatibility',
            genre: 'Sable Radio • Compatibility Stream',
            streamUrl: 'https://sableradio.uk/listen/sable_radio/radio.mp3',
            trackType: 'mp3',
            samplerate: '44.1 kHz',
            bitdepth: '16 bit',
            icon: 'fa fa-signal'
        }
    };
}

// -----------------------------------------------------------------------
// VOLUMIO LIFECYCLE
// -----------------------------------------------------------------------

ControllerSableRadio.prototype.onVolumioStart = function() {
    return libQ.resolve();
};

ControllerSableRadio.prototype.onStart = function() {
    var self = this;
    var defer = libQ.defer();

    self.mpdPlugin = self.commandRouter.pluginManager.getPlugin('music_service', 'mpd');
    self.addToBrowseSources();
    self.logger.info('[SableRadio] Plugin started');

    defer.resolve();
    return defer.promise;
};

ControllerSableRadio.prototype.onStop = function() {
    var self = this;
    var defer = libQ.defer();

    self.stopNowPlayingPolling();
    self.removeFromBrowseSources();

    defer.resolve();
    return defer.promise;
};

ControllerSableRadio.prototype.onRestart = function() {
    return libQ.resolve();
};

ControllerSableRadio.prototype.getConfigurationFiles = function() {
    return [];
};

// -----------------------------------------------------------------------
// PLAYBACK CONTROL
// -----------------------------------------------------------------------

ControllerSableRadio.prototype.clearAddPlayTrack = function(track) {
    var self = this;
    var defer = libQ.defer();

    self.currentChannel = self.getChannelFromUri(track.uri);
    self.currentUri = track.uri;
    self.isPlaying = true;

    var channel = self.channels[self.currentChannel];

    if (!channel) {
        defer.reject('Unknown channel');
        return defer.promise;
    }

    var streamUrl = channel.streamUrl;

    self.logger.info('[SableRadio] Playing: ' + channel.name + ' - ' + streamUrl);

    self.mpdPlugin.sendMpdCommand('stop', [])
        .then(function() {
            return self.mpdPlugin.sendMpdCommand('clear', []);
        })
        .then(function() {
            return self.mpdPlugin.sendMpdCommand('add "' + streamUrl + '"', []);
        })
        .then(function() {
            self.commandRouter.pushToastMessage('info', 'Sable Radio', 'Connecting to ' + channel.name + '...');
            return self.mpdPlugin.sendMpdCommand('play', []);
        })
        .then(function() {
            self.commandRouter.servicePushState({
                status: 'play',
                service: SERVICE_NAME,
                type: 'webradio',
                trackType: channel.trackType,
                radioType: 'sable',
                title: channel.name,
                artist: channel.genre,
                album: channel.description,
                albumart: '/albumart?sourceicon=music_service/sableradio/sableradiologo.svg',
                uri: track.uri,
                streaming: true,
                disableUiControls: true,
                samplerate: channel.samplerate,
                bitdepth: channel.bitdepth,
                duration: 0,
                seek: 0
            }, SERVICE_NAME);

            self.startNowPlayingPolling();

            defer.resolve();
        })
        .fail(function(err) {
            self.logger.error('[SableRadio] Play failed: ' + err);
            self.isPlaying = false;
            defer.reject(err);
        });

    return defer.promise;
};

ControllerSableRadio.prototype.stop = function() {
    var self = this;

    self.isPlaying = false;
    self.stopNowPlayingPolling();

    self.commandRouter.pushToastMessage('info', 'Sable Radio', 'Stopped playback');

    self.commandRouter.servicePushState({
        status: 'stop',
        service: SERVICE_NAME
    }, SERVICE_NAME);

    return self.mpdPlugin.stop();
};

ControllerSableRadio.prototype.pause = function() {
    var self = this;
    return self.stop();
};

ControllerSableRadio.prototype.resume = function() {
    var self = this;
    if (self.currentUri) {
        return self.clearAddPlayTrack({ uri: self.currentUri });
    }
    return libQ.resolve();
};

// -----------------------------------------------------------------------
// BROWSE / NAVIGATION
// -----------------------------------------------------------------------

ControllerSableRadio.prototype.addToBrowseSources = function() {
    var self = this;
    self.commandRouter.volumioAddToBrowseSources({
        name: 'Sable Radio',
        uri: 'sableradio',
        plugin_type: 'music_service',
        plugin_name: SERVICE_NAME,
        albumart: '/albumart?sourceicon=music_service/sableradio/sableradiologo.svg'
    });
};

ControllerSableRadio.prototype.removeFromBrowseSources = function() {
    var self = this;
    self.commandRouter.volumioRemoveToBrowseSources('Sable Radio');
};

ControllerSableRadio.prototype.handleBrowseUri = function(curUri) {
    var self = this;
    if (curUri.indexOf('sableradio') === 0) {
        return self.browseRoot();
    }
    return libQ.resolve({ navigation: { lists: [] } });
};

ControllerSableRadio.prototype.browseRoot = function() {
    var self = this;
    var defer = libQ.defer();
    var items = [];
    var keys = Object.keys(self.channels);

    for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var channel = self.channels[key];

        items.push({
            service: SERVICE_NAME,
            type: 'mywebradio',
            title: channel.name + ' (' + channel.description + ')',
            artist: channel.genre,
            icon: channel.icon,
            uri: 'sableradio/' + key,
            albumart: '/albumart?sourceicon=music_service/sableradio/sableradiologo.svg'
        });
    }

    defer.resolve({
        navigation: {
            lists: [{
                title: 'Sable Radio',
                availableListViews: ['list', 'grid'],
                items: items
            }],
            prev: { uri: '/' }
        }
    });

    return defer.promise;
};

ControllerSableRadio.prototype.explodeUri = function(uri) {
    var self = this;
    var defer = libQ.defer();

    var channelKey = self.getChannelFromUri(uri);
    var channel = self.channels[channelKey];

    if (!channel) {
        defer.reject('Unknown channel');
        return defer.promise;
    }

    defer.resolve([{
        service: SERVICE_NAME,
        type: 'track',
        trackType: channel.trackType,
        radioType: SERVICE_NAME,
        title: channel.name,
        name: channel.name,
        artist: channel.genre,
        album: channel.description,
        uri: uri,
        albumart: '/albumart?sourceicon=music_service/sableradio/sableradiologo.svg',
        duration: 0,
        samplerate: channel.samplerate,
        bitdepth: channel.bitdepth
    }]);

    return defer.promise;
};

ControllerSableRadio.prototype.search = function(query) {
    return libQ.resolve([]);
};

// -----------------------------------------------------------------------
// NOW PLAYING METADATA
// -----------------------------------------------------------------------

ControllerSableRadio.prototype.startNowPlayingPolling = function() {
    var self = this;

    self.stopNowPlayingPolling();
    self.fetchNowPlaying();
    self.nowPlayingTimer = setInterval(function() {
        self.fetchNowPlaying();
    }, NOWPLAYING_POLL_MS);
};

ControllerSableRadio.prototype.stopNowPlayingPolling = function() {
    var self = this;

    if (self.nowPlayingTimer) {
        clearInterval(self.nowPlayingTimer);
        self.nowPlayingTimer = null;
    }
};

ControllerSableRadio.prototype.ensureMpdPlaying = function() {
    var self = this;

    if (!self.isPlaying || !self.currentChannel) {
        return libQ.resolve();
    }

    return self.mpdPlugin.getState()
        .then(function(state) {
            if (state && state.status === 'play') {
                return;
            }

            var channel = self.channels[self.currentChannel];
            if (!channel) {
                return;
            }

            self.logger.info('[SableRadio] Stream connection dropped, reconnecting...');

            return self.mpdPlugin.sendMpdCommand('stop', [])
                .then(function() { return self.mpdPlugin.sendMpdCommand('clear', []); })
                .then(function() { return self.mpdPlugin.sendMpdCommand('add "' + channel.streamUrl + '"', []); })
                .then(function() { return self.mpdPlugin.sendMpdCommand('play', []); });
        })
        .fail(function(err) {
            self.logger.error('[SableRadio] Reconnect check failed: ' + err);
        });
};

ControllerSableRadio.prototype.fetchNowPlaying = function() {
    var self = this;

    if (!self.isPlaying) {
        return;
    }

    self.ensureMpdPlaying();

    var req = https.get(NOWPLAYING_URL, { timeout: 5000 }, function(res) {
        var body = '';
        res.on('data', function(chunk) { body += chunk; });
        res.on('end', function() {
            try {
                var data = JSON.parse(body);
                self.applyNowPlaying(data);
            } catch (e) {
                self.logger.error('[SableRadio] Failed to parse now-playing data: ' + e);
            }
        });
    });

    req.on('timeout', function() { req.destroy(); });
    req.on('error', function(err) {
        self.logger.error('[SableRadio] Now-playing request failed: ' + err.message);
    });
};

ControllerSableRadio.prototype.applyNowPlaying = function(data) {
    var self = this;

    if (!self.isPlaying || !self.currentChannel) {
        return;
    }

    var channel = self.channels[self.currentChannel];
    var np = data && data.now_playing;
    var song = np && np.song;

    if (!channel || !song || !song.title) {
        return;
    }

    var title = song.title;
    var artist = song.artist || channel.genre;
    var album = song.album || channel.description;
    var albumart = song.art || '/albumart?sourceicon=music_service/sableradio/sableradiologo.svg';
    var duration = np.duration || 0;
    var elapsedMs = (np.elapsed || 0) * 1000;

    var sableState = {
        status: 'play',
        service: SERVICE_NAME,
        type: 'webradio',
        trackType: channel.trackType,
        radioType: 'sable',
        name: title,
        title: title,
        artist: artist,
        album: album,
        albumart: albumart,
        uri: self.currentUri,
        streaming: true,
        disableUiControls: true,
        samplerate: channel.samplerate,
        bitdepth: channel.bitdepth,
        duration: duration,
        seek: elapsedMs
    };

    self.state = sableState;

    // Workaround: Volumio's state machine reverts title/artist/album to the
    // static queue-item values unless we also mutate the queue item itself
    // and reset its internal seek/prefetch timers to match. Same pattern
    // used by the official Radio Paradise plugin.
    try {
        var vState = self.commandRouter.stateMachine.getState();
        var queueItem = self.commandRouter.stateMachine.playQueue.arrayQueue[vState.position];

        if (queueItem && vState.service === SERVICE_NAME) {
            queueItem.name = title;
            queueItem.title = title;
            queueItem.artist = artist;
            queueItem.album = album;
            queueItem.albumart = albumart;
            queueItem.duration = duration;
            queueItem.samplerate = channel.samplerate;
            queueItem.bitdepth = channel.bitdepth;

            self.commandRouter.stateMachine.currentSeek = elapsedMs;
            self.commandRouter.stateMachine.playbackStart = Date.now() - elapsedMs;
            self.commandRouter.stateMachine.currentSongDuration = duration;
            self.commandRouter.stateMachine.askedForPrefetch = false;
            self.commandRouter.stateMachine.prefetchDone = false;
            self.commandRouter.stateMachine.simulateStopStartDone = false;
        }
    } catch (e) {
        self.logger.error('[SableRadio] Queue-item metadata update failed: ' + e);
    }

    self.commandRouter.servicePushState(sableState, SERVICE_NAME);
};

// -----------------------------------------------------------------------
// HELPERS
// -----------------------------------------------------------------------

ControllerSableRadio.prototype.getChannelFromUri = function(uri) {
    var self = this;
    if (!uri) return 'flac';
    var parts = uri.split('/');
    if (parts[0] === 'sableradio' && parts.length >= 2) {
        var channelKey = parts[1];
        if (self.channels[channelKey]) return channelKey;
    }
    return 'flac';
};
