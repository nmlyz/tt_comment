# TT LIVE コメントビューアー

TT LIVEの配信情報をリアルタイムで表示するコメントビューアーです。

## ✨ 機能

- リアルタイムコメント表示
- リアルタイムギフト通知
- TOP視聴者表示
- ライブいいね通知
- 参加通知
- 端末ごとの受信バッファ（再起動しても直前のコメントを復元表示）
- 切断時の自動再接続
- 配信情報に映像URLが含まれる場合はライブ映像も表示

## 🚀 使い方

ページを開いて、TTのユーザーIDまたは配信URLを入力して「接続」を押してください。

URLから直接接続することもできます。

https://nmlyz.github.io/tt_comment/?username=ユーザーID

## 🔗 クエリ

### username

接続するTTユーザーを指定します。

?username=ユーザーID

TTのプロフィールURLも指定できます。

?username=https://www.tiktok.com/@ユーザーID

### giftMute

ギフト通知音のON/OFFを指定します。

giftMute=0 → 音あり

giftMute=1 → ミュート

例：

https://nmlyz.github.io/tt_comment/?username=ユーザーID&giftMute=1

### giftSound

現在エラーが発生しているため、使用できません。

## 📱 対応

スマートフォン・PCなどのブラウザで利用できます。