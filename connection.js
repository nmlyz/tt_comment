class TikTokIOConnection {

  constructor(backendUrl) {

    // 互換のため引数は受けるが、接続先は Euler Stream 固定
    this.backendUrl = backendUrl || null;

    this.apiKey = 'euler_ZfUhrUMWMlWnYOb9bdmfDDoBMXAikuhcPt0D0YVE50g';

    this.uniqueId = null;
    this.options = null;
    this.socket = null;

    this.deviceId =
      TikTokIOConnection.getDeviceId();

    this.roomId = null;

    this.handlers = {};
    this._generation = 0;
    this.lastFrameAt = 0;
    this._sdkPromise = null;
  }

  on(eventName, eventHandler) {

    if (!this.handlers[eventName]) {
      this.handlers[eventName] = [];
    }

    this.handlers[eventName].push(eventHandler);
  }

  off(eventName, eventHandler) {

    const list = this.handlers[eventName];

    if (!list) {
      return;
    }

    if (!eventHandler) {
      delete this.handlers[eventName];
      return;
    }

    this.handlers[eventName] =
      list.filter(h => h !== eventHandler);
  }

  emitLocal(eventName, data) {

    const list = this.handlers[eventName];

    if (!list) {
      return;
    }

    list.slice().forEach(handler => {

      try {
        handler(data);
      } catch (e) {
        console.error(e);
      }
    });
  }

  loadSdk() {

    if (!this._sdkPromise) {

      this._sdkPromise =
        import('https://cdn.jsdelivr.net/npm/@eulerstream/euler-websocket-sdk/+esm')
          .catch(() => null);
    }

    return this._sdkPromise;
  }

  // 年齢制限等の配信は未ログインだと「配信していない」扱いになる。
  // 本人の TikTok ログインセッション（sessionid / tt-target-idc）を
  // 端末内 localStorage に保存してある場合だけ接続に付ける。
  static getSession() {

    try {

      const sessionId =
        window.localStorage.getItem('ttc_session_id');

      if (!sessionId) {
        return null;
      }

      return {
        sessionId: sessionId,
        ttTargetIdc:
          window.localStorage.getItem(
            'ttc_tt_target_idc'
          ) || null
      };

    } catch (e) {
      return null;
    }
  }

  async buildUrl(uniqueId) {

    const sdk = await this.loadSdk();
    const session =
      TikTokIOConnection.getSession();

    if (sdk && typeof sdk.createWebSocketUrl === 'function') {

      try {

        const options = {
          uniqueId: uniqueId,
          apiKey: this.apiKey
        };

        if (session) {
          options.sessionId = session.sessionId;

          if (session.ttTargetIdc) {
            options.ttTargetIdc =
              session.ttTargetIdc;
          }
        }

        return sdk.createWebSocketUrl(options);
      } catch (e) {
        // フォールバックへ
      }
    }

    let url = 'wss://ws.eulerstream.com' +
      '?uniqueId=' + encodeURIComponent(uniqueId) +
      '&apiKey=' + encodeURIComponent(this.apiKey);

    if (session) {

      url += '&sessionId=' +
        encodeURIComponent(session.sessionId);

      if (session.ttTargetIdc) {
        url += '&ttTargetIdc=' +
          encodeURIComponent(session.ttTargetIdc);
      }
    }

    return url;
  }

  static getDeviceId() {

    const KEY = 'ttc_device_id';

    try {

      let id =
        window.localStorage.getItem(KEY);

      if (id) {
        return id;
      }

      id = 'd-' +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2, 10);

      window.localStorage.setItem(KEY, id);

      return id;

    } catch (e) {

      return 'd-ephemeral';
    }
  }

  disconnect() {

    this._generation++;

    if (this.socket) {

      try {
        this.socket.close();
      } catch (e) {
        // ignore
      }

      this.socket = null;
    }
  }

  // ペイロード内から配信URL（HLS / FLV）を探す
  static extractStreamUrls(root) {

    const found = { hls: '', flv: '' };
    const seen = new Set();

    const pickFromMap = (map) => {

      if (!map || typeof map !== 'object') {
        return '';
      }

      const order =
        ['FULL_HD1', 'HD1', 'SD1', 'SD2', 'LD', 'FULL_HD', 'HD', 'SD'];

      for (const key of order) {

        if (
          typeof map[key] === 'string' &&
          map[key].startsWith('http')
        ) {
          return map[key];
        }
      }

      for (const key of Object.keys(map)) {

        if (
          typeof map[key] === 'string' &&
          map[key].startsWith('http')
        ) {
          return map[key];
        }
      }

      return '';
    };

    const walk = (node, depth) => {

      if (
        !node ||
        typeof node !== 'object' ||
        depth > 6 ||
        seen.has(node)
      ) {
        return;
      }

      seen.add(node);

      for (const key of Object.keys(node)) {

        const value = node[key];
        const lower = key.toLowerCase();

        if (
          !found.hls &&
          lower.includes('hls_pull_url')
        ) {

          if (
            typeof value === 'string' &&
            value.startsWith('http')
          ) {
            found.hls = value;
          } else {
            found.hls = pickFromMap(value);
          }
        }

        if (
          !found.flv &&
          lower.includes('flv_pull_url')
        ) {

          if (
            typeof value === 'string' &&
            value.startsWith('http')
          ) {
            found.flv = value;
          } else {
            found.flv = pickFromMap(value);
          }
        }

        if (
          typeof value === 'object' &&
          value !== null
        ) {
          walk(value, depth + 1);
        }
      }
    };

    walk(root, 0);

    return (found.hls || found.flv) ? found : null;
  }

  emitStreamInfo(data) {

    const urls =
      TikTokIOConnection.extractStreamUrls(data);

    if (urls) {
      this.emitLocal('streamInfo', urls);
    }

    return urls;
  }

  // Euler のルーム情報APIから配信URLを試みる（取れない場合は null）
  async fetchStreamUrls(roomId) {

    if (!roomId) {
      return null;
    }

    try {

      const res = await fetch(
        'https://api.eulerstream.com/webcast/rooms/' +
        encodeURIComponent(roomId) +
        '/room_info',
        {
          headers: {
            'x-api-key': this.apiKey
          }
        }
      );

      if (!res || !res.ok) {
        return null;
      }

      const json = await res.json();

      return this.emitStreamInfo(json);

    } catch (e) {
      return null;
    }
  }

  connect(uniqueId, options) {

    this.uniqueId = uniqueId;
    this.options = options || {};

    const generation = ++this._generation;

    if (this.socket) {

      try {
        this.socket.close();
      } catch (e) {
        // ignore
      }

      this.socket = null;
    }

    return new Promise((resolve, reject) => {

      let settled = false;
      let fallbackTimer = null;
      let timeoutTimer = null;

      const cleanup = () => {

        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
        }

        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
        }
      };

      const doResolve = (roomId) => {

        if (settled) {
          return;
        }

        settled = true;
        cleanup();

        resolve({
          roomId: roomId || null,
          isConnected: true
        });
      };

      const doReject = (message) => {

        if (settled) {
          return;
        }

        settled = true;
        cleanup();

        reject(message);
      };

      const start = async () => {

        let url;

        try {
          url = await this.buildUrl(uniqueId);
        } catch (e) {
          doReject('接続URLの生成に失敗しました');
          return;
        }

        if (generation !== this._generation) {
          doReject('接続がキャンセルされました');
          return;
        }

        const ws = new WebSocket(url);
        this.socket = ws;

        timeoutTimer = setTimeout(() => {

          if (!settled) {

            try {
              ws.close();
            } catch (e) {
              // ignore
            }

            doReject('接続がタイムアウトしました');
          }
        }, 20000);

        ws.addEventListener('open', () => {

          // 配信中なら通常はすぐデータが来る。
          // 何も来なくても開いたままなら接続成功とみなす保険。
          fallbackTimer = setTimeout(() => {

            if (ws.readyState === WebSocket.OPEN) {
              doResolve(null);
            }
          }, 10000);
        });

        ws.addEventListener('message', (event) => {

          if (generation !== this._generation) {
            return;
          }

          this.lastFrameAt = Date.now();

          this.handleFrame(
            event.data,
            (roomId) => doResolve(roomId)
          );
        });

        ws.addEventListener('close', (event) => {

          if (generation !== this._generation) {
            return;
          }

          if (!settled) {
            doReject({
              message: TikTokIOConnection.closeMessage(
                event.code,
                event.reason
              ),
              code: event.code
            });
          } else if (event.code === 4005) {
            this.emitLocal('streamEnd', {
              action: 'STREAM_END'
            });
          } else {
            // 配信終了ではなく接続だけ切れた。
            // 別アプリへ移って戻った時などに起きる
            this.emitLocal('disconnected', {
              code: event.code,
              reason: event.reason || ''
            });
          }
        });
      };

      start();
    });
  }

  isOpen() {
    return !!(
      this.socket &&
      this.socket.readyState === WebSocket.OPEN
    );
  }

  static closeMessage(code, reason) {

    switch (code) {
      case 4404:
        return '配信していません（オフラインです）';
      case 4401:
        return 'APIキーが無効です';
      case 4403:
        return '接続権限がありません';
      case 4429:
        return '接続数が上限に達しています';
      case 4400:
        return '接続オプションが不正です';
      case 4005:
        return '配信は終了しました';
      default:
        return '接続できませんでした' +
          (reason
            ? '：' + reason
            : (code ? '（' + code + '）' : ''));
    }
  }

  handleFrame(raw, onRoom) {

    if (typeof raw !== 'string') {
      return;
    }

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return;
    }

    const messages =
      Array.isArray(parsed.messages)
        ? parsed.messages
        : [parsed];

    messages.forEach(item => {

      if (!item || !item.type) {
        return;
      }

      this.handleEvent(item.type, item.data || {}, onRoom);
    });
  }

  handleEvent(type, data, onRoom) {

    switch (type) {

      case 'roomInfo': {

        const info =
          data.roomInfo || data || {};

        const rid =
          data.roomId ||
          info.id ||
          data.id ||
          null;

        if (rid) {
          this.roomId = rid;
        }

        this.emitStreamInfo(data);

        if (onRoom) {
          onRoom(rid);
        }

        break;
      }

      case 'room.status': {

        if (data.state === 'connected' && onRoom) {
          onRoom(data.roomId || null);
        }

        if (data.state === 'ended') {
          this.emitLocal('streamEnd', {
            action: 'STREAM_END'
          });
        }

        break;
      }

      case 'WebcastChatMessage': {

        const out = this.withUser(data);

        out.comment =
          data.comment != null
            ? String(data.comment)
            : (data.content || '');

        out.content = out.comment;

        this.attachCommon(out, data);
        this.emitLocal('chat', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastGiftMessage': {

        const out = this.withUser(data);
        const gift = data.giftDetails || data.gift || {};

        out.giftId =
          data.giftId != null
            ? data.giftId
            : (gift.id || '');

        out.giftName =
          gift.giftName || gift.name || '';

        out.giftPictureUrl =
          TikTokIOConnection.pickImageUrl(gift.giftImage) ||
          TikTokIOConnection.pickImageUrl(gift.image) ||
          TikTokIOConnection.pickImageUrl(gift.icon) ||
          '';

        out.diamondCount =
          Number(gift.diamondCount || 0);

        out.repeatCount =
          Number(data.repeatCount || 1);

        out.giftType =
          gift.giftType != null
            ? gift.giftType
            : (gift.type != null ? gift.type : 0);

        out.repeatEnd =
          data.repeatEnd === true ||
          Number(data.repeatEnd) > 0;

        out.describe = gift.describe || '';
        out.groupId = data.groupId || '';

        this.attachCommon(out, data);
        this.emitLocal('gift', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastLikeMessage': {

        const out = this.withUser(data);

        const total =
          data.totalLikeCount != null
            ? Number(data.totalLikeCount)
            : (data.total != null
              ? Number(data.total)
              : null);

        const delta =
          data.likeCount != null
            ? Number(data.likeCount)
            : (data.count != null
              ? Number(data.count)
              : null);

        if (total !== null && isFinite(total)) {
          out.likeCount = total;
        }

        if (delta !== null && isFinite(delta)) {
          out.likeCountDelta = delta;
        }

        if (
          out.likeCount === undefined &&
          out.likeCountDelta === undefined
        ) {
          out.likeCountDelta = 1;
        }

        this.attachCommon(out, data);
        this.emitLocal('like', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastMemberMessage': {

        const out = this.withUser(data);

        this.attachCommon(out, data);
        this.emitLocal('member', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastRoomUserSeqMessage': {

        const out = {};

        const viewerCount =
          data.viewerCount != null
            ? Number(data.viewerCount)
            : (data.total != null
              ? Number(data.total)
              : (data.totalUser != null
                ? Number(data.totalUser)
                : NaN));

        if (isFinite(viewerCount)) {
          out.viewerCount = viewerCount;
        }

        const ranksRaw =
          data.ranksList || data.ranks || data.topViewers || [];

        out.ranks = ranksRaw
          .map(rankItem => {

            if (!rankItem) {
              return null;
            }

            return {
              user: this.buildUser(
                rankItem.user || rankItem
              )
            };
          })
          .filter(rankItem =>
            rankItem &&
            (rankItem.user.id || rankItem.user.uniqueId)
          );

        this.emitLocal('roomUser', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastSocialMessage': {

        const out = this.withUser(data);

        const displayText =
          (data.common && data.common.displayText) ||
          data.displayText ||
          null;

        let displayType =
          displayText && displayText.displayType
            ? String(displayText.displayType)
            : '';

        if (!displayType) {
          displayType =
            (data.shareType || data.shareTarget)
              ? 'share'
              : 'follow';
        }

        out.displayType = displayType;

        out.label =
          displayText && displayText.defaultPattern
            ? String(displayText.defaultPattern)
            : '';

        this.attachCommon(out, data);
        this.emitLocal('social', out);
        this.notifyRoom(onRoom, data);

        break;
      }

      case 'WebcastControlMessage': {

        if (Number(data.action) === 3) {
          this.emitLocal('streamEnd', {
            action: 'STREAM_END'
          });
        }

        this.notifyRoom(onRoom, data);

        break;
      }

      default: {

        // その他のWebcastメッセージは接続確立の材料としてだけ使う
        if (type.startsWith('Webcast')) {
          this.notifyRoom(onRoom, data);
        }

        break;
      }
    }
  }

  notifyRoom(onRoom, data) {

    if (!onRoom) {
      return;
    }

    const roomId =
      data && data.common
        ? (data.common.roomId || null)
        : null;

    onRoom(roomId);
  }

  attachCommon(out, data) {

    if (data && data.common) {

      out.common = data.common;

      if (data.common.msgId != null) {
        out.msgId = String(data.common.msgId);
      }
    }
  }

  withUser(data) {

    const user = this.buildUser(data ? data.user : null);

    return {
      user: user,
      userId: user.id,
      uniqueId: user.uniqueId,
      nickname: user.nickname,
      profilePictureUrl:
        user.avatarThumb.urlList.length
          ? user.avatarThumb.urlList[0]
          : ''
    };
  }

  buildUser(raw) {

    if (!raw || typeof raw !== 'object') {

      return {
        id: '',
        idStr: '',
        displayId: '',
        uniqueId: '',
        nickname: '',
        avatarThumb: { urlList: [] }
      };
    }

    const avatarUrl =
      TikTokIOConnection.pickImageUrl(raw.avatarThumb) ||
      TikTokIOConnection.pickImageUrl(raw.profilePicture) ||
      TikTokIOConnection.pickImageUrl(raw.profilePictureMedium) ||
      TikTokIOConnection.pickImageUrl(raw.avatarJpg) ||
      '';

    const handle = raw.uniqueId || raw.displayId || '';

    const id =
      raw.userId != null
        ? String(raw.userId)
        : (raw.id != null
          ? String(raw.id)
          : (raw.idStr || ''));

    return {
      id: id,
      idStr: raw.idStr || id,
      displayId: handle,
      uniqueId: handle,
      nickname: raw.nickname || '',
      avatarThumb: {
        urlList: avatarUrl ? [avatarUrl] : []
      }
    };
  }

  static pickImageUrl(image) {

    if (!image || typeof image !== 'object') {
      return '';
    }

    const list = image.urlList || image.url || image.mUrls || [];

    if (Array.isArray(list) && list.length) {
      return String(list[0]);
    }

    return '';
  }
}


/* =========================================================
   LIVE RECEIVER

   WebSocket受信をUIから切り離した受信役。
   - 端末IDごとに接続を識別する
   - 受信したコメント等をユーザー名で
     名前空間を分けた localStorage リングバッファ
     （最新300件）に保存し、起動時に復元できるようにする
     （旧形式の端末ID付きキーが残っていれば引き継ぐ）
   - 切断時は指数バックオフで自動再接続する
   表示側はこのクラスのイベント購読だけを行う。
========================================================= */

class LiveReceiver {

  constructor(connection) {

    this.connection =
      connection || new TikTokIOConnection();

    this.deviceId =
      this.connection.deviceId ||
      TikTokIOConnection.getDeviceId();

    this.handlers = {};

    this.uniqueId = null;
    this.roomId = null;

    this.started = false;
    this.connected = false;
    this.connecting = false;

    this.retryCount = 0;
    this.retryTimer = null;

    this.buffer = [];
    this.bufferRoomId = null;
    this._restoredShown = false;
    this.everConnected = false;

    const self = this;

    ['chat', 'gift', 'like', 'social', 'member', 'roomUser']
      .forEach(name => {

        this.connection.on(name, (data) => {

          if (
            data &&
            data.common &&
            data.common.roomId
          ) {
            self.setRoomId(
              String(data.common.roomId)
            );
          }

          if (
            name === 'chat' ||
            name === 'gift' ||
            name === 'social'
          ) {
            self.pushBuffer(name, data);
          }

          self.emitLocal(name, data);
        });
      });

    this.connection.on('streamInfo', (urls) => {
      self.emitLocal('streamInfo', urls);
    });

    this.connection.on('streamEnd', (data) => {

      self.connected = false;

      self.emitLocal('streamEnd', data);

      self.scheduleRetry({
        message: '配信は終了しました。次の配信を待っています',
        code: 4005
      });
    });

    this.connection.on('disconnected', (data) => {

      self.connected = false;
      self.connecting = false;

      // すぐ繋ぎ直す。再接続表示は出さない
      self.scheduleRetry(
        {
          message: '切断されました',
          code: data && data.code
        },
        { quiet: true, delay: 800 }
      );
    });
  }

  on(eventName, eventHandler) {

    if (!this.handlers[eventName]) {
      this.handlers[eventName] = [];
    }

    this.handlers[eventName].push(eventHandler);
  }

  emitLocal(eventName, data) {

    const list = this.handlers[eventName];

    if (!list) {
      return;
    }

    list.slice().forEach(handler => {

      try {
        handler(data);
      } catch (e) {
        console.error(e);
      }
    });
  }

  emitStatus(state, message, extra) {

    const payload = {
      state: state,
      message: message || '',
      deviceId: this.deviceId,
      roomId: this.roomId,
      attempt: this.retryCount
    };

    if (extra) {
      Object.assign(payload, extra);
    }

    this.emitLocal('status', payload);
  }

  bufferKey() {

    return 'ttc_buffer_' +
      (this.uniqueId || '');
  }

  legacyBufferKeys() {

    const keys = [];

    try {

      const suffix =
        '_' + (this.uniqueId || '');

      for (
        let i = 0;
        i < window.localStorage.length;
        i++
      ) {

        const k =
          window.localStorage.key(i);

        if (
          k &&
          k.indexOf('ttc_buffer_') === 0 &&
          k.length > suffix.length &&
          k.slice(-suffix.length) === suffix &&
          k !== this.bufferKey()
        ) {
          keys.push(k);
        }
      }

    } catch (e) {}

    return keys;
  }

  loadBuffer() {

    this.buffer = [];
    this.bufferRoomId = null;

    // 旧キー（端末ID付き）に残った履歴は引き継がない。
    // どの配信のものか今の配信と照合できない分が
    // 復元される原因になるため、その場で消す
    this.legacyBufferKeys().forEach(k => {
      try {
        window.localStorage.removeItem(k);
      } catch (e) {}
    });

    try {

      const raw =
        window.localStorage.getItem(
          this.bufferKey()
        );

      if (raw) {

        const parsed = JSON.parse(raw);

        if (
          parsed &&
          !Array.isArray(parsed) &&
          parsed.roomId &&
          Array.isArray(parsed.items)
        ) {
          // 配信ID付きの分だけ保持する。画面に出すのは
          // 接続した今の配信IDと一致した時だけ（maybeRestore）
          this.buffer =
            parsed.items.slice(-LiveReceiver.BUFFER_MAX);
          this.bufferRoomId =
            String(parsed.roomId);
        } else {
          // 旧形式（配信IDなし）は過去配信の履歴で、
          // 今の配信のものか確認できないため破棄する
          this.buffer = [];
          this.bufferRoomId = null;
          try {
            window.localStorage.removeItem(
              this.bufferKey()
            );
          } catch (e) {}
        }
      }

    } catch (e) {
      this.buffer = [];
      this.bufferRoomId = null;
    }
  }

  // 保存済み履歴は、今接続している配信と配信IDが
  // 一致した時だけ画面に出す。一致が分かるまでは出さない
  maybeRestore() {

    if (
      this.roomId &&
      this.bufferRoomId === this.roomId &&
      this.buffer.length &&
      !this._restoredShown
    ) {
      this._restoredShown = true;
      this.emitLocal(
        'restore',
        this.buffer.slice()
      );
    }
  }

  saveBuffer() {

    try {

      window.localStorage.setItem(
        this.bufferKey(),
        JSON.stringify({
          roomId: this.bufferRoomId,
          items: this.buffer.slice(
            -LiveReceiver.BUFFER_MAX
          )
        })
      );

    } catch (e) {
      // 保存できなくても受信は続ける
    }
  }

  // 接続した配信が保存済み履歴の配信と違う（または旧形式で
  // 確認できない）場合は、過去配信の履歴を破棄して表示も消す
  setRoomId(roomId) {

    if (!roomId) {
      return;
    }

    roomId = String(roomId);

    if (this.bufferRoomId === roomId) {
      this.roomId = roomId;
      this.maybeRestore();
      return;
    }

    const hadBuffer = this.buffer.length > 0;
    const hadShown =
      this._restoredShown || !!this.roomId;

    this.buffer = [];
    this.bufferRoomId = roomId;
    this.roomId = roomId;
    this._restoredShown = false;
    this.saveBuffer();

    if (hadBuffer || hadShown) {
      this.emitLocal('restoreClear', null);
    }
  }

  pushBuffer(kind, data) {

    // 今の配信IDが確定していない間は保存しない。
    // 過去配信の履歴に今のコメントが混ざるのを防ぐ
    if (
      !this.started ||
      !data ||
      !this.roomId ||
      this.bufferRoomId !== this.roomId
    ) {
      return;
    }

    try {

      // 表示に要る項目だけ保存する（common 等の大きな
      // ペイロードを入れると容量上限で保存自体が失敗する）
      const slim = {};

      [
        'user', 'userId', 'uniqueId', 'nickname',
        'profilePictureUrl', 'comment', 'content',
        'msgId', 'giftId', 'giftName',
        'giftPictureUrl', 'diamondCount',
        'repeatCount', 'giftType', 'repeatEnd',
        'describe', 'groupId', 'displayType', 'label'
      ].forEach(k => {
        if (data[k] !== undefined) {
          slim[k] = data[k];
        }
      });

      this.buffer.push({
        kind: kind,
        ts: Date.now(),
        data: JSON.parse(JSON.stringify(slim))
      });

      if (this.buffer.length > LiveReceiver.BUFFER_MAX) {
        this.buffer =
          this.buffer.slice(-LiveReceiver.BUFFER_MAX);
      }

      this.saveBuffer();

    } catch (e) {
      // 循環参照等で保存できないデータは捨てる
    }
  }

  start(uniqueId) {

    const changed =
      this.uniqueId !== uniqueId;

    if (changed) {

      this.stop();

      this.uniqueId = uniqueId;
      this.roomId = null;
      this.retryCount = 0;
      this._restoredShown = false;

      this.loadBuffer();
    }

    // 保存済み履歴は開いた時点で出す。
    // 別配信だと分かったら setRoomId が表示ごと消す
    if (this.buffer.length && !this._restoredShown) {
      this._restoredShown = true;
      this.emitLocal('restore', this.buffer.slice());
    }

    this.started = true;

    this.attempt();
  }

  stop() {

    this.started = false;
    this.connected = false;
    this.connecting = false;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  attempt(quiet) {

    if (
      !this.started ||
      this.connecting ||
      this.connected
    ) {
      return;
    }

    this.connecting = true;

    if (!quiet) {
      this.emitStatus(
        'connecting',
        '接続中...'
      );
    }

    const self = this;

    this.connection.connect(
      this.uniqueId,
      {
        enableExtendedGiftInfo: true
      }
    ).then(state => {

      self.connecting = false;
      self.connected = true;
      self.everConnected = true;
      self.retryCount = 0;

      if (state && state.roomId) {
        self.setRoomId(state.roomId);
      }

      self.emitStatus(
        'connected',
        '接続中 @' + self.uniqueId
      );

      if (self.roomId) {
        self.connection
          .fetchStreamUrls(self.roomId)
          .catch(() => {});
      }

    }).catch(error => {

      self.connecting = false;
      self.connected = false;

      const info =
        error && typeof error === 'object'
          ? error
          : { message: String(error) };

      self.scheduleRetry(info, { quiet: !!quiet });
    });
  }

  scheduleRetry(info, options) {

    if (!this.started || this.retryTimer) {
      return;
    }

    const code = info && info.code;

    // 配信していない・配信終了は再接続しない
    if (code === 4404 || code === 4005) {
      this.emitStatus(
        'offline',
        (info && info.message) || '配信していません',
        { code: code }
      );
      return;
    }

    this.retryCount++;

    // オフライン・終了・権限系は短間隔で叩いても変わらない。
    // 理由を表示したまま、ゆっくり配信開始を待つ
    const slow =
      code === 4404 ||
      code === 4005 ||
      code === 4401 ||
      code === 4403 ||
      code === 4429;

    const delay = (options && options.delay)
      ? options.delay
      : slow
      ? 60000
      : Math.min(
          LiveReceiver.RETRY_MAX_MS,
          LiveReceiver.RETRY_BASE_MS *
            Math.pow(2, Math.min(this.retryCount - 1, 5))
        );

    const reason =
      (info && info.message) ||
      '切断されました';

    // 短い切断の繋ぎ直しは表示を変えない。
    // 何度も失敗した時と、オフライン等の理由がある時だけ出す
    const quiet =
      options &&
      options.quiet &&
      !slow &&
      this.retryCount <= 4;

    if (!quiet) {
      this.emitStatus(
        'reconnecting',
        reason +
          '（' +
          Math.round(delay / 1000) +
          '秒後に再確認）',
        { nextRetryMs: delay, code: code }
      );
    }

    const self = this;

    this.retryTimer = setTimeout(() => {

      self.retryTimer = null;

      self.attempt(!!(options && options.quiet));

    }, delay);
  }

  // 画面復帰・回線復帰時に即時再接続を試みる
  poke() {

    if (!this.started || this.connecting) {
      return;
    }

    // 別アプリへ移ってすぐ戻っただけなら、接続が
    // 生きていることがある。その場合は何もしない
    if (
      this.connection.isOpen &&
      this.connection.isOpen()
    ) {
      this.connected = true;
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      return;
    }

    if (this.connected && !this.everConnected) {
      return;
    }

    this.connected = false;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    // 繋ぎ直しは静かにやる（表示を再接続に変えない）
    this.attempt(this.everConnected);
  }

  // 裏から戻った時用。接続が生きてるように見えても
  // 実際は死んでいて、裏の間のコメントが来ないことがある。
  // 繋ぎ直すと直近のコメントがまとめて送られてくる
  forceReconnect() {

    if (!this.started || this.connecting) {
      return;
    }

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    this.connected = false;

    if (this.connection.disconnect) {
      this.connection.disconnect();
    }

    this.attempt(true);
  }
}

LiveReceiver.BUFFER_MAX = 300;
LiveReceiver.RETRY_BASE_MS = 1000;
LiveReceiver.RETRY_MAX_MS = 30000;
