import fs from 'node:fs';

const src = fs.readFileSync(new URL('../connection.js', import.meta.url), 'utf8');
const TikTokIOConnection = new Function(src + '\nreturn TikTokIOConnection;')();

const conn = new TikTokIOConnection('https://sacrifice-nico.com');
const events = [];
for (const name of ['chat', 'gift', 'like', 'member', 'roomUser', 'social', 'streamEnd']) {
  conn.on(name, (data) => events.push([name, data]));
}

const userA = { userId: '123', idStr: '123', uniqueId: 'alice', nickname: 'Alice', profilePicture: { url: ['https://img/a.jpg'] } };
const userB = { userId: '456', idStr: '456', uniqueId: 'bob', nickname: 'Bob', profilePicture: { url: ['https://img/b.jpg'] } };

let roomNotified = null;
const onRoom = (roomId) => { if (roomNotified === null) roomNotified = roomId; };

const bundle = JSON.stringify({
  timestamp: 1,
  messages: [
    { type: 'workerInfo', data: { isLoggedIn: false } },
    { type: 'WebcastChatMessage', data: { user: userA, comment: 'hello', common: { msgId: '999', roomId: '777' } } },
    { type: 'WebcastGiftMessage', data: { user: userA, giftId: 42, repeatCount: 3, repeatEnd: 1, giftDetails: { id: '42', giftName: 'Rose', diamondCount: 1, giftType: 1, describe: 'sent Rose', giftImage: { url: ['https://img/g.png'] } }, common: { msgId: '1000', roomId: '777' } } },
    { type: 'WebcastLikeMessage', data: { user: userB, likeCount: 5, totalLikeCount: 120, common: { msgId: '1001', roomId: '777' } } },
    { type: 'WebcastRoomUserSeqMessage', data: { viewerCount: 55, ranksList: [{ user: userB, coinCount: 10 }], common: { msgId: '1002', roomId: '777' } } },
    { type: 'WebcastSocialMessage', data: { user: userB, common: { msgId: '1003', roomId: '777', displayText: { displayType: 'pm_main_follow_message', defaultPattern: '{0:user} followed the LIVE creator' } } } },
    { type: 'WebcastMemberMessage', data: { user: userA, common: { msgId: '1004', roomId: '777' } } }
  ]
});

conn.handleFrame(bundle, onRoom);

const byName = Object.fromEntries(events.map(([n, d]) => [n, d]));
const assert = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + ' ' + label);

assert(roomNotified === '777', 'roomId notified = ' + roomNotified);
assert(byName.chat && byName.chat.comment === 'hello', 'chat.comment');
assert(byName.chat && byName.chat.common.msgId === '999' && byName.chat.msgId === '999', 'chat common.msgId/msgId');
assert(byName.chat && byName.chat.uniqueId === 'alice' && byName.chat.profilePictureUrl === 'https://img/a.jpg', 'chat flat user fields');
assert(byName.chat && byName.chat.user.avatarThumb.urlList[0] === 'https://img/a.jpg' && byName.chat.user.displayId === 'alice', 'chat nested user');
assert(byName.gift && byName.gift.giftName === 'Rose' && byName.gift.diamondCount === 1 && byName.gift.repeatCount === 3, 'gift name/diamond/repeat');
assert(byName.gift && byName.gift.giftType === 1 && byName.gift.repeatEnd === true && byName.gift.giftPictureUrl === 'https://img/g.png', 'gift type/repeatEnd/picture');
assert(byName.like && byName.like.likeCount === 120 && byName.like.likeCountDelta === 5, 'like total/delta');
assert(byName.roomUser && byName.roomUser.viewerCount === 55, 'roomUser viewerCount');
assert(byName.roomUser && byName.roomUser.ranks.length === 1 && byName.roomUser.ranks[0].user.uniqueId === 'bob', 'roomUser ranks user');
assert(byName.social && byName.social.displayType.includes('follow') && byName.social.label.includes('{0:user}'), 'social displayType/label');
assert(byName.member && byName.member.uniqueId === 'alice', 'member user');
console.log('events emitted:', events.map(([n]) => n).join(', '));
