use anchor_lang::prelude::*;

use crate::StrikeError;

pub const RECEIVER_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
pub const PRICE_UPDATE_V2_DISC: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

pub struct Price {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
}

// PriceUpdateV2: disc(8) write_authority(32) verification_level(1 or 2) PriceFeedMessage posted_slot(8)
pub fn parse_price_update(data: &[u8]) -> Result<Price> {
    require!(
        data.len() >= 41 && data[..8] == PRICE_UPDATE_V2_DISC,
        StrikeError::BadPriceUpdate
    );
    require!(data[40] == 1, StrikeError::NotFullyVerified);
    let m = &data[41..];
    require!(m.len() >= 84, StrikeError::BadPriceUpdate);
    let i64_at = |o: usize| i64::from_le_bytes(m[o..o + 8].try_into().unwrap());
    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&m[..32]);
    Ok(Price {
        feed_id,
        price: i64_at(32),
        conf: u64::from_le_bytes(m[40..48].try_into().unwrap()),
        expo: i32::from_le_bytes(m[48..52].try_into().unwrap()),
        publish_time: i64_at(52),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(level: &[u8]) -> Vec<u8> {
        let mut d = PRICE_UPDATE_V2_DISC.to_vec();
        d.extend([7u8; 32]);
        d.extend(level);
        d.extend([9u8; 32]);
        d.extend(7_188_542_200i64.to_le_bytes());
        d.extend(3_859_800u64.to_le_bytes());
        d.extend((-8i32).to_le_bytes());
        d.extend(1_796_182_556i64.to_le_bytes());
        d.extend([0u8; 32]);
        d
    }

    #[test]
    fn parses_full_update() {
        let p = parse_price_update(&sample(&[1])).unwrap();
        assert_eq!(p.feed_id, [9u8; 32]);
        assert_eq!(p.price, 7_188_542_200);
        assert_eq!(p.conf, 3_859_800);
        assert_eq!(p.expo, -8);
        assert_eq!(p.publish_time, 1_796_182_556);
    }

    #[test]
    fn rejects_partial_update() {
        assert!(parse_price_update(&sample(&[0, 5])).is_err());
    }

    #[test]
    fn rejects_wrong_discriminator() {
        let mut d = sample(&[1]);
        d[0] ^= 1;
        assert!(parse_price_update(&d).is_err());
    }
}
